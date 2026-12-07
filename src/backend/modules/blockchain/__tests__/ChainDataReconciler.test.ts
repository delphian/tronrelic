/**
 * Unit tests for finding and refetching blocks missing from the ClickHouse chain data.
 *
 * The repair job spends calls on the TronGrid queue block sync shares, so the
 * tests pin what keeps that cost bounded: a clean check makes no refetch at
 * all, repairs wait while sync is behind, a run stops at its limit and after
 * repeated TronGrid failures, and a block that keeps failing is given up on.
 * They also pin what an operator reads: the counts and status on the snapshot,
 * and the run streak the health banner reports on. And they pin that a stored
 * block waiting for its receipts is left untouched while receipts cannot be
 * fetched, because refetching it then would clear its gap without repairing it.
 */
import { describe, it, expect, vi, type Mock } from 'vitest';
import type { IClickHouseService } from '@/types';
import { ChainDataReconciler, type IChainDataBlockSource, type IChainDataRepairSink } from '../chain-data/ChainDataReconciler.js';
import type { IChainDataRows } from '../chain-data/buildChainDataRows.js';
import { RECEIPT_GAP_REASON_PREFIX } from '../chain-data/buildReceiptGapReason.js';

/** A fixed clock, so every stamped time is predictable. */
const NOW = new Date(Date.UTC(2026, 9, 25, 23, 41, 0, 0));

/** The newest stored block in every scenario. */
const NEWEST = 1_000_000;

/** What the fake ClickHouse answers. */
interface IFakeChainData {
    /** The newest stored block, or 0 for an empty table. */
    newest?: number;
    /** Holes between stored blocks, as `[start, end, recent]`. */
    holes?: Array<[number, number, boolean]>;
    /** Blocks stored only in part because a write failed. */
    partial?: number[];
    /** Stored blocks whose newest gap says they are waiting for receipts. */
    awaitingReceipts?: number[];
    /** An error every query throws, to stand in for an unreachable ClickHouse. */
    failWith?: Error;
    /** Blocks the writer never stored, so the confirmation query leaves them out. */
    unwritten?: number[];
}

/**
 * Build a ClickHouse fake that answers each of the reconciler's four queries.
 *
 * The confirmation query is matched first because it also names `_ingest_gap`.
 *
 * @param data - What the newest-block, hole, partial-block, and confirmation
 *               queries return.
 * @returns The fake, with a spy on `query` for assertions.
 */
function buildClickHouse(data: IFakeChainData): { clickhouse: IClickHouseService; query: ReturnType<typeof vi.fn> } {
    const query = vi.fn(async (sql: string, params?: Record<string, unknown>) => {
        let rows: Record<string, unknown>[] = [];
        if (data.failWith) {
            throw data.failWith;
        }
        if (sql.includes('written_at')) {
            rows = ((params?.blocks as number[] | undefined) ?? [])
                .filter(blockNumber => !(data.unwritten ?? []).includes(blockNumber))
                .map(blockNumber => ({ block_number: String(blockNumber) }));
        } else if (sql.includes('AS newest')) {
            rows = [{ newest: String(data.newest ?? NEWEST) }];
        } else if (sql.includes('lagInFrame')) {
            rows = (data.holes ?? []).map(([start, end, recent]) => ({ gap_start: String(start), gap_end: String(end), recent: recent ? 1 : 0 }));
        } else if (sql.includes('_ingest_gap')) {
            rows = [
                ...(data.partial ?? []).map(blockNumber => ({ block_number: String(blockNumber), awaiting_receipts: 0 })),
                ...(data.awaitingReceipts ?? []).map(blockNumber => ({ block_number: String(blockNumber), awaiting_receipts: 1 }))
            ];
        }
        return rows;
    });
    return { clickhouse: { query } as unknown as IClickHouseService, query };
}

/**
 * Build a block source that returns empty rows for every block, or fails for
 * the blocks listed.
 *
 * @param failing - Blocks whose refetch rejects, as TronGrid failing would.
 * @param receipts - Answers whether receipt fetching is switched on. A function,
 *                   so a test can turn the switch on or off between runs.
 * @returns The source, with spies on both of its methods.
 */
function buildSource(
    failing: number[] = [],
    receipts: () => boolean = () => true
): IChainDataBlockSource & { fetchChainDataRows: ReturnType<typeof vi.fn>; areReceiptsEnabled: ReturnType<typeof vi.fn> } {
    return {
        fetchChainDataRows: vi.fn(async (blockNumber: number, _receiptsRequired: boolean): Promise<IChainDataRows> => {
            if (failing.includes(blockNumber)) {
                throw new Error(`TronGrid refused block ${blockNumber}`);
            }
            return { blockNumber, blockTimestamp: '2026-10-25 18:36:51.000', tables: {} };
        }),
        areReceiptsEnabled: vi.fn(async (): Promise<boolean> => receipts())
    };
}

/**
 * Build a writer stand-in that records what it was handed.
 *
 * @returns The sink, with spies on `submit` and `drain`.
 */
function buildSink(): IChainDataRepairSink & { submit: Mock<(rows: IChainDataRows) => void>; drain: Mock<() => Promise<void>> } {
    return {
        submit: vi.fn<(rows: IChainDataRows) => void>(),
        drain: vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
    };
}

describe('ChainDataReconciler', () => {
    it('reports never-run before its first run', () => {
        const { clickhouse } = buildClickHouse({});
        const reconciler = new ChainDataReconciler(clickhouse, buildSource(), buildSink(), { isSyncCaughtUp: () => true });

        expect(reconciler.getSnapshot()).toMatchObject({ status: 'never-run', lastRunAt: null, remaining: 0 });
    });

    it('makes no refetch when nothing is missing', async () => {
        const { clickhouse } = buildClickHouse({});
        const source = buildSource();
        const reconciler = new ChainDataReconciler(clickhouse, source, buildSink(), { isSyncCaughtUp: () => true, now: () => NOW });

        const snapshot = await reconciler.run();

        expect(snapshot).toMatchObject({ status: 'clean', missingBlocks: 0, remaining: 0, consecutiveRunsWithGaps: 0, lastRunAt: NOW.toISOString() });
        expect(source.fetchChainDataRows).not.toHaveBeenCalled();
    });

    it('checks only below the settle margin and inside the window', async () => {
        const { clickhouse, query } = buildClickHouse({});
        const reconciler = new ChainDataReconciler(clickhouse, buildSource(), buildSink(), {
            isSyncCaughtUp: () => true,
            windowDays: 7,
            settleBlocks: 50
        });

        await reconciler.run();

        expect(query).toHaveBeenCalledWith(expect.stringContaining('lagInFrame'), { windowDays: 7, ceiling: NEWEST - 50 });
        // The partial-block query also gets the start of a receipt gap's reason,
        // which is how it tells a block waiting for receipts from a failed write.
        expect(query).toHaveBeenCalledWith(
            expect.stringContaining('startsWith(reason, {receiptGapPrefix:String})'),
            { windowDays: 7, ceiling: NEWEST - 50, receiptGapPrefix: RECEIPT_GAP_REASON_PREFIX }
        );
    });

    it('never names an aggregate after the column it reads', async () => {
        const { clickhouse, query } = buildClickHouse({ holes: [[500, 500, true]], partial: [700] });
        const reconciler = new ChainDataReconciler(clickhouse, buildSource(), buildSink(), { isSyncCaughtUp: () => true });

        await reconciler.run();

        // ClickHouse resolves a name in WHERE to a SELECT alias first, so
        // `max(recorded_at) AS recorded_at` puts an aggregate in WHERE and the
        // server rejects the query. A fake cannot catch that, so check the text.
        const shadowing = query.mock.calls
            .map(call => call[0] as string)
            .flatMap(sql => [...sql.matchAll(/\w+\(\s*([\w.]+)\s*\)\s+AS\s+(\w+)/g)])
            .filter(match => match[1].split('.').pop() === match[2])
            .map(match => match[0]);
        expect(query.mock.calls.length).toBeGreaterThanOrEqual(4);
        expect(shadowing).toEqual([]);
    });

    it('skips the hole and partial queries when the block table is empty', async () => {
        const { clickhouse, query } = buildClickHouse({ newest: 0 });
        const reconciler = new ChainDataReconciler(clickhouse, buildSource(), buildSink(), { isSyncCaughtUp: () => true });

        const snapshot = await reconciler.run();

        expect(snapshot.status).toBe('clean');
        expect(query).toHaveBeenCalledTimes(1);
    });

    it('refetches missing and partly written blocks newest first and hands them to the writer', async () => {
        const { clickhouse } = buildClickHouse({ holes: [[500, 502, true]], partial: [700] });
        const source = buildSource();
        const sink = buildSink();
        const reconciler = new ChainDataReconciler(clickhouse, source, sink, { isSyncCaughtUp: () => true, repairChunkSize: 2 });

        const snapshot = await reconciler.run();

        expect(source.fetchChainDataRows.mock.calls.map(call => call[0])).toEqual([700, 502, 501, 500]);
        expect(sink.submit).toHaveBeenCalledTimes(4);
        expect(sink.drain).toHaveBeenCalledTimes(2);
        expect(snapshot).toMatchObject({
            status: 'repaired',
            missingBlocks: 3,
            partialBlocks: 1,
            missingLast24h: 3,
            oldestMissing: 500,
            newestMissing: 700,
            repaired: 4,
            repairFailures: 0,
            remaining: 0,
            consecutiveRunsWithGaps: 1
        });
    });

    it('counts but does not refetch while sync is behind', async () => {
        const { clickhouse } = buildClickHouse({ holes: [[500, 509, false]] });
        const source = buildSource();
        const reconciler = new ChainDataReconciler(clickhouse, source, buildSink(), { isSyncCaughtUp: () => false });

        const snapshot = await reconciler.run();

        expect(source.fetchChainDataRows).not.toHaveBeenCalled();
        expect(snapshot).toMatchObject({ status: 'skipped', missingBlocks: 10, missingLast24h: 0, remaining: 10 });
        expect(snapshot.message).toContain('behind');
    });

    it('stops at the per-run limit and says the next runs continue', async () => {
        const { clickhouse } = buildClickHouse({ holes: [[500, 504, true]] });
        const source = buildSource();
        const reconciler = new ChainDataReconciler(clickhouse, source, buildSink(), { isSyncCaughtUp: () => true, maxRepairsPerRun: 2 });

        const snapshot = await reconciler.run();

        expect(source.fetchChainDataRows).toHaveBeenCalledTimes(2);
        expect(snapshot).toMatchObject({ status: 'incomplete', repaired: 2, remaining: 3 });
        expect(snapshot.message).toContain('at most 2 blocks');
    });

    it('stops the run after repeated TronGrid failures', async () => {
        const { clickhouse } = buildClickHouse({ holes: [[500, 509, true]] });
        const source = buildSource([509, 508, 507]);
        const reconciler = new ChainDataReconciler(clickhouse, source, buildSink(), { isSyncCaughtUp: () => true, maxConsecutiveFailures: 3 });

        const snapshot = await reconciler.run();

        expect(source.fetchChainDataRows).toHaveBeenCalledTimes(3);
        expect(snapshot).toMatchObject({ status: 'incomplete', repaired: 0, repairFailures: 3, remaining: 10 });
        expect(snapshot.message).toContain('TronGrid failed 3 refetches in a row');
    });

    it('stops starting repairs once the time budget is spent', async () => {
        const { clickhouse } = buildClickHouse({ holes: [[500, 509, true]] });
        const source = buildSource();
        let clock = NOW.getTime();
        const reconciler = new ChainDataReconciler(clickhouse, source, buildSink(), {
            isSyncCaughtUp: () => true,
            timeBudgetMs: 1000,
            now: () => {
                clock += 400;
                return new Date(clock);
            }
        });

        const snapshot = await reconciler.run();

        expect(source.fetchChainDataRows.mock.calls.length).toBeLessThan(10);
        expect(snapshot.status).toBe('incomplete');
        expect(snapshot.message).toContain('time budget');
    });

    it('gives up on a block after it has failed the maximum number of times', async () => {
        const { clickhouse } = buildClickHouse({ holes: [[500, 500, true]] });
        const source = buildSource([500]);
        const reconciler = new ChainDataReconciler(clickhouse, source, buildSink(), {
            isSyncCaughtUp: () => true,
            maxAttemptsPerBlock: 2,
            maxConsecutiveFailures: 10
        });

        await reconciler.run();
        await reconciler.run();
        const snapshot = await reconciler.run();

        expect(source.fetchChainDataRows).toHaveBeenCalledTimes(2);
        expect(snapshot).toMatchObject({ status: 'incomplete', remaining: 1, consecutiveRunsWithGaps: 3 });
        expect(snapshot.message).toContain('no longer tried');
    });

    it('counts a block whose rows could not be built as a failure, not a repair', async () => {
        const { clickhouse } = buildClickHouse({ holes: [[500, 500, true]] });
        const source: IChainDataBlockSource = {
            fetchChainDataRows: async blockNumber => ({ blockNumber, blockTimestamp: '', tables: {}, failure: 'mapping bug' }),
            areReceiptsEnabled: async () => true
        };
        const sink = buildSink();
        const reconciler = new ChainDataReconciler(clickhouse, source, sink, { isSyncCaughtUp: () => true });

        const snapshot = await reconciler.run();

        expect(sink.submit).toHaveBeenCalledTimes(1);
        expect(snapshot).toMatchObject({ repaired: 0, repairFailures: 1, remaining: 1 });
    });

    it('does not count a submitted block as repaired when ClickHouse does not hold it', async () => {
        const { clickhouse } = buildClickHouse({ holes: [[500, 501, true]], unwritten: [500, 501] });
        const sink = buildSink();
        const reconciler = new ChainDataReconciler(clickhouse, buildSource(), sink, { isSyncCaughtUp: () => true });

        const snapshot = await reconciler.run();

        expect(sink.submit).toHaveBeenCalledTimes(2);
        expect(snapshot).toMatchObject({ status: 'incomplete', repaired: 0, repairFailures: 2, remaining: 2 });
    });

    it('resets the run streak once a run finds nothing missing', async () => {
        const holes: Array<[number, number, boolean]> = [[500, 500, true]];
        const { clickhouse } = buildClickHouse({ holes });
        const reconciler = new ChainDataReconciler(clickhouse, buildSource(), buildSink(), { isSyncCaughtUp: () => false });

        await reconciler.run();
        expect((await reconciler.run()).consecutiveRunsWithGaps).toBe(2);

        holes.length = 0;
        expect((await reconciler.run()).consecutiveRunsWithGaps).toBe(0);
    });

    it('refetches a block waiting for receipts and tells the source the receipts are required', async () => {
        const { clickhouse } = buildClickHouse({ holes: [[500, 500, true]], partial: [700], awaitingReceipts: [800] });
        const source = buildSource();
        const reconciler = new ChainDataReconciler(clickhouse, source, buildSink(), { isSyncCaughtUp: () => true });

        const snapshot = await reconciler.run();

        // Only the block waiting for receipts is marked. A hole or a failed
        // write is repaired however the switch is set, so it is not.
        expect(source.fetchChainDataRows.mock.calls).toEqual([[800, true], [700, false], [500, false]]);
        expect(snapshot).toMatchObject({ status: 'repaired', missingBlocks: 1, partialBlocks: 2, newestMissing: 800, repaired: 3, remaining: 0 });
        expect(snapshot.message).toBeNull();
    });

    /**
     * Guards against the repair job clearing a receipt gap without repairing
     * it. With the switch off, a refetch returns rows without receipts, the
     * newer block row makes the gap look repaired, and the block is never
     * fetched again, even after the switch is turned back on.
     */
    it('leaves a block waiting for receipts untouched while receipt fetching is off, and repairs the rest', async () => {
        const { clickhouse } = buildClickHouse({ holes: [[500, 500, true]], partial: [700], awaitingReceipts: [800, 801] });
        const source = buildSource([], () => false);
        const sink = buildSink();
        const reconciler = new ChainDataReconciler(clickhouse, source, sink, { isSyncCaughtUp: () => true });

        const snapshot = await reconciler.run();

        expect(source.fetchChainDataRows.mock.calls.map(call => call[0])).toEqual([700, 500]);
        expect(sink.submit).toHaveBeenCalledTimes(2);
        // The waiting blocks are left out of the counts, because this run
        // cannot repair them, and named in the message so they stay visible.
        expect(snapshot).toMatchObject({ status: 'repaired', missingBlocks: 1, partialBlocks: 1, newestMissing: 700, repaired: 2, remaining: 0 });
        expect(snapshot.message).toContain('2 stored blocks are waiting for receipts');
    });

    it('reports a clean run with a note when only blocks waiting for receipts remain and the switch is off', async () => {
        const { clickhouse } = buildClickHouse({ awaitingReceipts: [800] });
        const source = buildSource([], () => false);
        const reconciler = new ChainDataReconciler(clickhouse, source, buildSink(), { isSyncCaughtUp: () => true });

        await reconciler.run();
        const snapshot = await reconciler.run();

        expect(source.fetchChainDataRows).not.toHaveBeenCalled();
        // Not a gap the job is failing to close, so the streak that raises an
        // error log after two runs stays at zero.
        expect(snapshot).toMatchObject({ status: 'clean', partialBlocks: 0, remaining: 0, consecutiveRunsWithGaps: 0 });
        expect(snapshot.message).toContain('1 stored block is waiting for receipts');
    });

    it('refetches the waiting blocks once receipt fetching is switched on, with none of their attempts used', async () => {
        const { clickhouse } = buildClickHouse({ awaitingReceipts: [800] });
        let receiptsOn = false;
        const source = buildSource([], () => receiptsOn);
        const reconciler = new ChainDataReconciler(clickhouse, source, buildSink(), { isSyncCaughtUp: () => true, maxAttemptsPerBlock: 1 });

        // More runs with the switch off than the block has attempts.
        await reconciler.run();
        await reconciler.run();
        receiptsOn = true;
        const snapshot = await reconciler.run();

        expect(source.fetchChainDataRows.mock.calls).toEqual([[800, true]]);
        expect(snapshot).toMatchObject({ status: 'repaired', partialBlocks: 1, repaired: 1, remaining: 0 });
    });

    it('does not ask whether receipts are on when no block is waiting for them', async () => {
        const { clickhouse } = buildClickHouse({ holes: [[500, 500, true]], partial: [700] });
        const source = buildSource();
        const reconciler = new ChainDataReconciler(clickhouse, source, buildSink(), { isSyncCaughtUp: () => true });

        await reconciler.run();

        // The answer is a database read, and most runs have nothing waiting.
        expect(source.areReceiptsEnabled).not.toHaveBeenCalled();
    });

    it('records a failed check on the snapshot and rejects so the scheduler sees it', async () => {
        const { clickhouse } = buildClickHouse({ failWith: new Error('connection refused') });
        const reconciler = new ChainDataReconciler(clickhouse, buildSource(), buildSink(), { isSyncCaughtUp: () => true });

        await expect(reconciler.run()).rejects.toThrow('connection refused');
        expect(reconciler.getSnapshot()).toMatchObject({ status: 'failed', message: 'The chain data check failed: connection refused' });
    });
});
