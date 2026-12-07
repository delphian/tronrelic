/**
 * @fileoverview Pins what migration `005_record_gaps_for_blocks_without_receipts` reads and writes.
 *
 * An operator runs this migration on production, and it decides which stored
 * blocks the chain data repair job fetches again. It must record a gap for
 * each stored block that has transactions but no receipts, and it must record
 * nothing when there are too many of them, because that many almost always
 * means receipts were switched off for part of the stored range and those
 * blocks are deliberately not refetched. It must also finish without an error in every
 * case it expects, because a migration that throws stops the backend on a
 * MongoDB without transactions.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import type { IClickHouseService } from '@/types';
import { CHAIN_DATA_REPAIR_WINDOW_DAYS } from '../chain-data/buildChainDataSchema.js';
import { migration } from '../migrations/005_record_gaps_for_blocks_without_receipts.js';

/** The time the migration runs at in every case, so `recorded_at` is predictable. */
const NOW = new Date(Date.UTC(2026, 11, 7, 9, 30, 15, 250));

/**
 * Build the rows the candidate query answers with.
 *
 * @param count - How many blocks to return, numbered upwards from 88,078,044.
 * @returns One row per block, with the height as a string the way ClickHouse
 *          returns a 64-bit integer.
 */
function candidateRows(count: number): Array<{ block_number: string; provider: string }> {
    return Array.from({ length: count }, (_unused, index) => ({
        block_number: String(88_078_044 + index),
        provider: 'trongrid'
    }));
}

/**
 * A fake ClickHouse connection that answers the table lookup and the candidate
 * query, and records every insert.
 *
 * @param tables - The table names the `system.tables` lookup finds.
 * @param candidates - The rows the candidate query returns.
 * @returns The fake and its query and insert spies.
 */
function createClickHouse(tables: string[], candidates: Array<{ block_number: string; provider: string }>) {
    const query = vi.fn(async (sql: string, _params?: Record<string, unknown>) => (
        sql.includes('system.tables') ? tables.map(name => ({ name })) : candidates
    ));
    const insert = vi.fn(async (_table: string, _rows: Array<Record<string, unknown>>, _options?: unknown) => undefined);
    const clickhouse = { query, insert, exec: vi.fn() } as unknown as IClickHouseService;
    return { clickhouse, query, insert };
}

describe('migration 005_record_gaps_for_blocks_without_receipts', () => {
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('records a gap for each stored block that has transactions but no receipts', async () => {
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        vi.useFakeTimers();
        vi.setSystemTime(NOW);
        const { clickhouse, insert } = createClickHouse(['block', '_ingest_gap'], candidateRows(2));

        await migration.up({ database: {} as never, clickhouse });

        expect(insert).toHaveBeenCalledTimes(1);
        const [table, rows, options] = insert.mock.calls[0];
        expect(table).toBe('tron._ingest_gap');
        // Stamped when the migration runs, which is later than each block row
        // was written, so the repair job's query selects the block. The reason
        // starts with the text the repair job recognises a block waiting for
        // receipts by, written out here because the job matches rows already
        // recorded on it, so it must not change.
        expect(rows).toEqual([
            {
                block_number: 88_078_044,
                reason: expect.stringMatching(/^receipts missing: .*migration 005/),
                recorded_at: '2026-12-07 09:30:15.250',
                _provider: 'trongrid'
            },
            {
                block_number: 88_078_045,
                reason: expect.stringMatching(/^receipts missing: .*migration 005/),
                recorded_at: '2026-12-07 09:30:15.250',
                _provider: 'trongrid'
            }
        ]);
        // Synchronous, so a failed insert throws here instead of surfacing
        // later in the asynchronous-insert log after the migration is marked done.
        expect(options).toEqual({ synchronous: true });
    });

    it('judges each block by its newest row and asks for one more block than it will record', async () => {
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        const { clickhouse, query } = createClickHouse(['block', '_ingest_gap'], candidateRows(1));

        await migration.up({ database: {} as never, clickhouse });

        const [sql, params] = query.mock.calls[1];
        // A block the repair job has already rewritten with receipts has an
        // older row without them, and that older row must not select it.
        expect(sql).toContain('FROM tron.block');
        expect(sql).toContain('argMax(transaction_count, _ingested_at) > 0');
        expect(sql).toContain('argMax(toUInt8(_receipts_fetched), _ingested_at) = 0');
        // The repair job reads only blocks inside its window, so an older
        // block must not count against the limit.
        expect(sql).toContain('WHERE timestamp >= now64(3) - INTERVAL {windowDays:UInt32} DAY');
        // One past the limit is how the migration knows the limit was passed.
        expect(params).toEqual({ limit: 1001, windowDays: CHAIN_DATA_REPAIR_WINDOW_DAYS });
    });

    it('records nothing when more blocks qualify than short receipt answers can explain', async () => {
        // That many blocks without receipts almost always means the switch was
        // off for part of the stored range, and handing them to the repair job
        // would spend two TronGrid calls per block on data an operator chose
        // not to collect.
        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        const { clickhouse, insert } = createClickHouse(['block', '_ingest_gap'], candidateRows(1001));

        await expect(migration.up({ database: {} as never, clickhouse })).resolves.toBeUndefined();

        expect(insert).not.toHaveBeenCalled();
        expect(log).toHaveBeenCalledWith(expect.stringContaining('nothing was recorded'));
        // The count is a guess, so the line also says what to do when the
        // guess was wrong, because the migration does not run a second time.
        expect(log).toHaveBeenCalledWith(expect.stringContaining('follow-up migration'));
    });

    it('records up to the limit itself', async () => {
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        const { clickhouse, insert } = createClickHouse(['block', '_ingest_gap'], candidateRows(1000));

        await migration.up({ database: {} as never, clickhouse });

        expect(insert.mock.calls[0][1]).toHaveLength(1000);
    });

    it('records nothing when every stored block has its receipts', async () => {
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        const { clickhouse, insert } = createClickHouse(['block', '_ingest_gap'], []);

        await migration.up({ database: {} as never, clickhouse });

        expect(insert).not.toHaveBeenCalled();
    });

    it('does nothing when the writer has not created both tables yet', async () => {
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        const { clickhouse, query, insert } = createClickHouse(['block'], candidateRows(2));

        await migration.up({ database: {} as never, clickhouse });

        // Only the table lookup ran; the candidate query would fail on a missing table.
        expect(query).toHaveBeenCalledTimes(1);
        expect(insert).not.toHaveBeenCalled();
    });

    it('does nothing when ClickHouse is not configured', async () => {
        vi.spyOn(console, 'log').mockImplementation(() => undefined);

        await expect(migration.up({ database: {} as never })).resolves.toBeUndefined();
    });
});
