/**
 * Unit tests for the counterparty check's chain reads.
 *
 * The check grades an address on what these reads return, so the failures
 * that matter are the quiet ones: a read too big for a busy address must be
 * retried over a week rather than reported as nothing found, a quota or busy
 * failure must not be retried, a fund trace cut short by a limit must say so,
 * and one asset's trace failing must fail the whole flow read rather than let
 * the other asset's result stand in for both. A read over a window with no
 * stored blocks must fail rather than come back empty, since empty is graded
 * clear. Every read must be charged to the visitor's quota key.
 */
import { describe, it, expect } from 'vitest';
import { transferPatternIndexSql } from '../chain-data/buildChainDataSchema.js';
import { lookalikePatternSql } from '../chain-data/lookalikePatternSql.js';
import { CounterpartyChainReader } from '../chain-query/CounterpartyChainReader.js';
import { FINAL_READ_SETTINGS } from '../chain-query/tools/chainQueryToolShared.js';
import type { IChainQueryToolkit } from '../chain-query/ChainQueryToolkit.js';
import { buildPermissionChangesTool } from '../chain-query/tools/buildPermissionChangesTool.js';
import { buildTraceFlowTool } from '../chain-query/tools/buildTraceFlowTool.js';
import { buildToolkit, OTHER, PEER, USDT, WALLET, type QueryHandler } from './chainQueryTestToolkit.js';

/** The visitor's query, charged to one quota key. */
const QUERY = { address: WALLET, quotaKey: 'user-1' };

/**
 * Build a reader whose tools and queries run against the fake ClickHouse reader.
 *
 * @param toolkit - The test toolkit the reader reads through.
 * @returns The reader, with 21 days of retention.
 */
function buildReader(toolkit: IChainQueryToolkit): CounterpartyChainReader {
    return new CounterpartyChainReader(toolkit, {
        flow: buildTraceFlowTool(toolkit),
        permissions: buildPermissionChangesTool(toolkit, { addressWindowRules: { defaultHours: 168, maxHours: 504 } })
    }, 21);
}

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
 * Answer the trace tool's hop query with one edge per frontier address.
 *
 * @param edges - For each asset type, the counterparty each frontier address sent to.
 * @returns A query handler for the hop query; other queries get no rows.
 */
function traceHandler(edges: Record<string, Record<string, string>>): QueryHandler {
    return (sql, params) => {
        let rows: unknown[] = [];
        if (sql.includes('LIMIT {branches:UInt32} BY address')) {
            const byAddress = edges[String(params.assetType)] ?? {};
            rows = (params.frontier as string[])
                .filter(address => byAddress[address])
                .map(address => ({
                    address,
                    counterparty: byAddress[address],
                    transfers: '1',
                    total: '5000000',
                    first_at: '2026-09-24 10:00:00.000',
                    last_at: '2026-09-24 10:00:00.000',
                    branches_available: '1'
                }));
        }
        return rows;
    };
}

describe('CounterpartyChainReader.contacts', () => {
    it('returns one row per counterparty with both directions and a value count per direction, charged to the visitor', async () => {
        const { toolkit, reads } = buildToolkit((sql) => (sql.includes('value_received')
            ? [{ counterparty: PEER, sent: '3', received: '1', value_sent: '2', value_received: '1', total: '2' }, { counterparty: OTHER, sent: '0', received: '4', value_sent: '0', value_received: '0', total: '2' }]
            : []));

        const read = await buildReader(toolkit).contacts(QUERY);

        expect(read).toEqual({
            status: 'ok',
            data: {
                contacts: [
                    { address: PEER, sent: 3, received: 1, valueSent: 2, valueReceived: 1 },
                    { address: OTHER, sent: 0, received: 4, valueSent: 0, valueReceived: 0 }
                ],
                total: 2,
                windowDays: 21
            }
        });
        expect(reads.every(entry => entry.quotaKey === 'user-1')).toBe(true);
        expect(reads.find(entry => entry.sql.includes('value_received'))?.params).toEqual(expect.objectContaining({ usdt: USDT, threshold: 1_000_000 }));
    });

    it('retries over the last week when the full history is too large', async () => {
        let calls = 0;
        const { toolkit, reads } = buildToolkit((sql) => {
            let rows: unknown[] = [];
            if (sql.includes('value_received')) {
                calls += 1;
                if (calls === 1) {
                    throw clickHouseError('158');
                }
                rows = [{ counterparty: PEER, sent: '1', received: '0', value_sent: '1', value_received: '0', total: '1' }];
            }
            return rows;
        });

        const read = await buildReader(toolkit).contacts(QUERY);

        expect(read.status).toBe('ok');
        if (read.status === 'ok') {
            expect(read.data.windowDays).toBe(7);
        }
        const starts = reads.filter(entry => entry.sql.includes('value_received')).map(entry => String(entry.params.from));
        expect(starts).toHaveLength(2);
        expect(starts[1] > starts[0]).toBe(true);
    });

    it('does not retry a used-up quota, which a shorter read would not fix', async () => {
        const { toolkit, reads } = buildToolkit((sql) => {
            if (sql.includes('value_received')) {
                throw clickHouseError('201');
            }
            return [];
        });

        const read = await buildReader(toolkit).contacts(QUERY);

        expect(read).toEqual({ status: 'error', reason: 'quota' });
        expect(reads.filter(entry => entry.sql.includes('value_received'))).toHaveLength(1);
    });
});

describe('CounterpartyChainReader.lookalikes', () => {
    it('searches the contacts for the checked address\'s pattern and reports which lookalikes moved value', async () => {
        const { toolkit, reads } = buildToolkit((sql) => (sql.includes('AS lookalike')
            ? [
                { contact: PEER, lookalike: 'TXFBaaa1', value_transfers: '3' },
                { contact: PEER, lookalike: 'TXFBzzz2', value_transfers: '0' }
            ]
            : []));

        const read = await buildReader(toolkit).lookalikes(QUERY, [PEER, OTHER]);

        expect(read).toEqual({ status: 'ok', data: [{ contact: PEER, lookalikes: ['TXFBaaa1', 'TXFBzzz2'], valueLookalikes: ['TXFBaaa1'] }] });
        const params = reads.find(entry => entry.sql.includes('AS lookalike'))?.params;
        expect(params).toEqual(expect.objectContaining({
            contacts: [PEER, OTHER],
            address: WALLET,
            pattern: `${WALLET.slice(0, 4)}${WALLET.slice(-4)}`,
            usdt: USDT,
            threshold: 1_000_000
        }));
    });

    it('filters on the indexed pattern expression and lets FINAL use the skip index', async () => {
        const { toolkit, reads } = buildToolkit(() => []);

        await buildReader(toolkit).lookalikes(QUERY, [PEER]);

        // ClickHouse matches a skip index to a filter by expression, and ignores
        // skip indexes under FINAL without the setting. Losing either sends the
        // search back to reading every transfer of every contact, which a busy
        // address's exchange contacts put over the account's row limit.
        const sql = reads.find(entry => entry.sql.includes('AS lookalike'))?.sql ?? '';
        expect(sql).toContain(`${lookalikePatternSql('counterparty')} = {pattern:String}`);
        expect(transferPatternIndexSql()).toContain(lookalikePatternSql('counterparty'));
        expect(sql.trimEnd().endsWith(FINAL_READ_SETTINGS)).toBe(true);
    });

    it('runs no query when there are no contacts to search', async () => {
        const { toolkit, reads } = buildToolkit(() => []);

        const read = await buildReader(toolkit).lookalikes(QUERY, []);

        expect(read).toEqual({ status: 'ok', data: [] });
        expect(reads).toHaveLength(0);
    });
});

describe('CounterpartyChainReader.flow', () => {
    it('merges the USDT and TRX traces, keeping each address at its nearest hop', async () => {
        const { toolkit } = buildToolkit(traceHandler({
            trx: { [WALLET]: PEER, [PEER]: OTHER },
            trc20: { [WALLET]: OTHER }
        }));

        const read = await buildReader(toolkit).flow(QUERY, 'forward');

        expect(read).toEqual({
            status: 'ok',
            data: {
                nodes: [
                    { address: PEER, hops: 1, asset: 'trx' },
                    { address: OTHER, hops: 1, asset: 'usdt' }
                ],
                windowHours: 168,
                complete: true
            }
        });
    });

    it('reports a trace a read limit cut short as incomplete', async () => {
        const { toolkit } = buildToolkit((sql, params) => {
            if (sql.includes('LIMIT {branches:UInt32} BY address') && (params.frontier as string[]).includes(PEER)) {
                throw clickHouseError('158');
            }
            return traceHandler({ trx: { [WALLET]: PEER }, trc20: {} })(sql, params);
        });

        const read = await buildReader(toolkit).flow(QUERY, 'forward');

        expect(read.status).toBe('ok');
        if (read.status === 'ok') {
            expect(read.data.complete).toBe(false);
            expect(read.data.nodes).toEqual([{ address: PEER, hops: 1, asset: 'trx' }]);
        }
    });

    // Guards the decision that the trace's branch cap is sampling rather than
    // an incomplete read: it applies to nearly every active address, so
    // counting it would leave the flow signal never running.
    it('reports a trace the branch cap sampled as complete', async () => {
        const base = traceHandler({ trx: { [WALLET]: PEER }, trc20: {} });
        const { toolkit } = buildToolkit((sql, params) => (base(sql, params) as Array<Record<string, unknown>>)
            .map(row => ({ ...row, branches_available: '40' })));

        const read = await buildReader(toolkit).flow(QUERY, 'forward');

        expect(read.status).toBe('ok');
        if (read.status === 'ok') {
            expect(read.data.complete).toBe(true);
        }
    });
});

describe('CounterpartyChainReader coverage', () => {
    // Guards the rule that absence of evidence is never graded clear. With no
    // block stored for the window, each read used to answer success with an
    // empty list, which the grader reads as `clear`.
    it('reports every read as incomplete history when the window holds no stored blocks', async () => {
        const { toolkit } = buildToolkit(() => [], []);
        const reader = buildReader(toolkit);

        const [contacts, flow, permissions, lookalikes] = await Promise.all([
            reader.contacts(QUERY),
            reader.flow(QUERY, 'forward'),
            reader.permissionChanges(QUERY),
            reader.lookalikes(QUERY, [PEER])
        ]);

        expect(contacts).toEqual({ status: 'error', reason: 'incomplete-history' });
        expect(flow).toEqual({ status: 'error', reason: 'incomplete-history' });
        expect(permissions).toEqual({ status: 'error', reason: 'incomplete-history' });
        expect(lookalikes).toEqual({ status: 'error', reason: 'incomplete-history' });
    });
});

describe('CounterpartyChainReader.permissionChanges', () => {
    it('reports no updates with no newest change', async () => {
        const { toolkit } = buildToolkit(() => []);

        const read = await buildReader(toolkit).permissionChanges(QUERY);

        expect(read).toEqual({ status: 'ok', data: { updates: 0, lastChangeAt: null, lastOwnerControl: null, windowDays: 21 } });
    });

    it('reports a busy account as busy', async () => {
        const { toolkit } = buildToolkit(() => {
            throw clickHouseError('202');
        });

        const read = await buildReader(toolkit).permissionChanges(QUERY);

        expect(read).toEqual({ status: 'error', reason: 'busy' });
    });
});
