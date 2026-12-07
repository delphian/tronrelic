/**
 * Unit tests for the fees paid check's chain reads.
 *
 * The check prints these figures as what a wallet paid, so the failures that
 * matter are the quiet ones: a stored history with no receipts must read as
 * no window rather than a zero-length one, a wallet with no calls must read
 * as all zeros rather than fail, fees must be converted from SUN exactly
 * once, and a refused read must carry the reason the page words its message
 * from. Every read must be charged to the caller's quota key, and the wallet
 * must reach ClickHouse as a bound parameter.
 */
import { describe, it, expect } from 'vitest';
import { FeesPaidChainReader } from '../chain-query/FeesPaidChainReader.js';
import { buildToolkit, WALLET, type QueryHandler } from './chainQueryTestToolkit.js';

/** The span every burn read in these tests covers. */
const SINCE = new Date('2026-09-03T12:00:00.000Z');
const UNTIL = new Date('2026-09-24T12:00:00.000Z');

/** One burn read for the test wallet, charged to one quota key. */
const QUERY = { address: WALLET, since: SINCE, until: UNTIL, limit: 5_000, quotaKey: 'user-1' };

/**
 * Build a ClickHouse error carrying one error code, as `@clickhouse/client` reports it.
 *
 * @param code - The ClickHouse error code.
 * @returns The error.
 */
function clickHouseError(code: string): Error {
    return Object.assign(new Error('ClickHouse refused the query'), { code });
}

/**
 * Answer the reader's three queries from fixed rows.
 *
 * @param rows - The rows for the window, call count, and burn queries.
 * @returns A query handler that tells the three apart by the table and columns they read.
 */
function handler(rows: { window?: unknown[]; calls?: unknown[]; burn?: unknown[] }): QueryHandler {
    return (sql) => {
        let result: unknown[] = [];
        if (sql.includes('_receipts_fetched')) {
            result = rows.window ?? [];
        } else if (sql.includes('uniqExact(tx_id)')) {
            result = rows.calls ?? [];
        } else if (sql.includes('transaction_info')) {
            result = rows.burn ?? [];
        }
        return result;
    };
}

describe('FeesPaidChainReader', () => {
    describe('window', () => {
        it('returns the span of stored blocks with receipts, in ISO time with a whole day count', async () => {
            const { toolkit, reads } = buildToolkit(handler({
                window: [{ start: '2026-09-03 12:00:00.000', end: '2026-09-24 11:59:57.000', blocks: '604800' }]
            }));

            const read = await new FeesPaidChainReader(toolkit).window('anon:abc');

            expect(read).toEqual({
                status: 'ok',
                data: { start: '2026-09-03T12:00:00.000Z', end: '2026-09-24T11:59:57.000Z', days: 21 }
            });
            expect(reads).toHaveLength(1);
            expect(reads[0].quotaKey).toBe('anon:abc');
        });

        /**
         * Block sync marks an empty block as having its receipts even when
         * receipts are not being collected. A span built from those blocks
         * would hold no receipt, and the check would tell an active wallet it
         * signed no contract calls.
         */
        it('counts only blocks that had transactions, so empty blocks cannot make a span on their own', async () => {
            const { toolkit, reads } = buildToolkit(handler({
                window: [{ start: '2026-09-03 12:00:00.000', end: '2026-09-24 11:59:57.000', blocks: '604800' }]
            }));

            await new FeesPaidChainReader(toolkit).window('anon:abc');

            expect(reads[0].sql).toContain('_receipts_fetched AND transaction_count > 0');
        });

        it('returns no window when no stored block has receipts', async () => {
            const { toolkit } = buildToolkit(handler({ window: [{ start: '1970-01-01 00:00:00.000', end: '1970-01-01 00:00:00.000', blocks: '0' }] }));

            const read = await new FeesPaidChainReader(toolkit).window('user-1');

            expect(read).toEqual({ status: 'ok', data: null });
        });

        it('counts a span shorter than a day as one day', async () => {
            const { toolkit } = buildToolkit(handler({
                window: [{ start: '2026-09-24 09:00:00.000', end: '2026-09-24 11:00:00.000', blocks: 2400 }]
            }));

            const read = await new FeesPaidChainReader(toolkit).window('user-1');

            expect(read.status === 'ok' && read.data?.days).toBe(1);
        });
    });

    describe('burn', () => {
        it('converts fees from SUN and reports how far back the summed calls reach', async () => {
            const { toolkit, reads } = buildToolkit(handler({
                calls: [{ calls: '7' }],
                burn: [{
                    transactions: '7',
                    burning_transactions: '4',
                    energy_fee_sun: '54600000',
                    burned_energy: '546000',
                    covered_energy: '195000',
                    net_fee_sun: '1035000',
                    oldest_call_at: '2026-09-10 08:30:00.000'
                }]
            }));

            const read = await new FeesPaidChainReader(toolkit).burn(QUERY);

            expect(read).toEqual({
                status: 'ok',
                data: {
                    transactions: 7,
                    burningTransactions: 4,
                    energyFeeTrx: 54.6,
                    burnedEnergy: 546000,
                    coveredEnergy: 195000,
                    bandwidthFeeTrx: 1.035,
                    callsInWindow: 7,
                    oldestCallAt: '2026-09-10T08:30:00.000Z'
                }
            });
            expect(reads).toHaveLength(2);
            for (const recorded of reads) {
                expect(recorded.quotaKey).toBe('user-1');
                expect(recorded.params).toMatchObject({
                    address: WALLET,
                    since: '2026-09-03 12:00:00.000',
                    until: '2026-09-24 12:00:00.000',
                    limit: 5_000
                });
                expect(recorded.sql).not.toContain(WALLET);
            }
        });

        it('returns all zeros and no oldest call for a wallet that signed no calls', async () => {
            const { toolkit } = buildToolkit(handler({
                calls: [{ calls: '0' }],
                burn: [{
                    transactions: '0',
                    burning_transactions: '0',
                    energy_fee_sun: '0',
                    burned_energy: '0',
                    covered_energy: '0',
                    net_fee_sun: '0',
                    oldest_call_at: ''
                }]
            }));

            const read = await new FeesPaidChainReader(toolkit).burn(QUERY);

            expect(read).toEqual({
                status: 'ok',
                data: {
                    transactions: 0,
                    burningTransactions: 0,
                    energyFeeTrx: 0,
                    burnedEnergy: 0,
                    coveredEnergy: 0,
                    bandwidthFeeTrx: 0,
                    callsInWindow: 0,
                    oldestCallAt: null
                }
            });
        });

        it('reports every call in the span when more exist than were summed', async () => {
            const { toolkit } = buildToolkit(handler({
                calls: [{ calls: '18250' }],
                burn: [{
                    transactions: '5000',
                    burning_transactions: '5000',
                    energy_fee_sun: '65000000000',
                    burned_energy: '650000000',
                    covered_energy: '0',
                    net_fee_sun: '0',
                    oldest_call_at: '2026-09-20 00:00:00.000'
                }]
            }));

            const read = await new FeesPaidChainReader(toolkit).burn(QUERY);

            expect(read.status === 'ok' && read.data.callsInWindow).toBe(18250);
            expect(read.status === 'ok' && read.data.transactions).toBe(5000);
        });

        it('reports a read over the row limit as too large', async () => {
            const { toolkit } = buildToolkit(() => {
                throw clickHouseError('158');
            });

            const read = await new FeesPaidChainReader(toolkit).burn(QUERY);

            expect(read).toEqual({ status: 'error', reason: 'too-large' });
        });

        it('reports a used-up quota as quota and a full account as busy', async () => {
            const quota = buildToolkit(() => {
                throw clickHouseError('201');
            });
            const busy = buildToolkit(() => {
                throw clickHouseError('202');
            });

            expect(await new FeesPaidChainReader(quota.toolkit).burn(QUERY)).toEqual({ status: 'error', reason: 'quota' });
            expect(await new FeesPaidChainReader(busy.toolkit).window('user-1')).toEqual({ status: 'error', reason: 'busy' });
        });

        it('reports an unexpected failure as failed', async () => {
            const { toolkit } = buildToolkit(() => {
                throw new Error('socket hang up');
            });

            const read = await new FeesPaidChainReader(toolkit).burn(QUERY);

            expect(read).toEqual({ status: 'error', reason: 'failed' });
        });
    });
});
