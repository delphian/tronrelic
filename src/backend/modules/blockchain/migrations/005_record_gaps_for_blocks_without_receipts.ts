/**
 * @fileoverview Records a gap for each stored block that has transactions but
 * no receipts, so the chain data repair job fetches those blocks again.
 *
 * Block sync used to accept an empty receipts answer from TronGrid as final.
 * The block was stored with `_receipts_fetched = false`, and nothing fetched
 * it again, because the repair job selects only blocks that are missing or
 * have a `tron._ingest_gap` row newer than their block row. Sync now records
 * that row itself. This migration records it for the blocks stored before.
 *
 * Facts that shape it:
 * - A block stored while the receipts switch was off looks the same in
 *   `tron.block`, and those blocks are deliberately not refetched. Nothing
 *   stored records when the switch was on, so the count is the only evidence:
 *   more candidates than `MAX_BLOCKS` almost always means such a stretch is in
 *   the stored range, and the migration then records nothing and logs why. A
 *   long spell of TronGrid failing to serve receipts would look the same.
 * - It reads the newest row per block rather than using `FINAL`, so the answer
 *   does not depend on which parts ClickHouse has merged.
 * - It ends with a log line rather than an error in every case it expects,
 *   because a migration that throws stops the backend on a MongoDB without
 *   transactions.
 * - The repair job refetches at most 100 blocks per five-minute run, and only
 *   blocks inside its window, which is one day short of the retention period.
 *   The candidate query filters to that same window, so the limit counts only
 *   blocks the job can reach.
 *
 * @module backend/modules/blockchain/migrations/005_record_gaps_for_blocks_without_receipts
 */

import type { IMigration, IMigrationContext } from '@/types';
import { formatClickHouseDateTime64Utc } from '../../../lib/formatClickHouseDateTime64Utc.js';
import { CHAIN_DATA_DATABASE, CHAIN_DATA_REPAIR_WINDOW_DAYS } from '../chain-data/buildChainDataSchema.js';
import { buildReceiptGapReason } from '../chain-data/buildReceiptGapReason.js';

/** Names this migration in each log line. */
const LOG_PREFIX = '[Migration blockchain 005]';

/** The table holding one row per stored block, with its `_receipts_fetched` flag. */
const BLOCK_TABLE = `${CHAIN_DATA_DATABASE}.block`;

/** The table the repair job reads to find stored blocks that need fetching again. */
const GAP_TABLE = `${CHAIN_DATA_DATABASE}._ingest_gap`;

/**
 * Most blocks this migration hands to the repair job.
 *
 * Short receipt answers are rare: about fifty blocks in twenty-one days on the
 * deployment this was written for. An hour stored with the receipts switch off
 * is 1,200 blocks. A count above this limit therefore almost always means the
 * repair job's window includes a stretch with the switch off, and refetching
 * that stretch would spend two TronGrid calls per block on data an operator
 * chose not to collect.
 *
 * The limit is a guess from the count, because nothing stored records when
 * the switch was on. It can be wrong both ways. A count at or under the limit
 * can include a short stretch stored with the switch off, and those blocks are
 * queued too, which costs their TronGrid calls and stores receipts nobody
 * asked for. A long spell of TronGrid failing to serve receipts can pass the
 * limit, and then nothing is recorded. A completed migration does not run
 * again, so recording those blocks afterwards takes a follow-up migration
 * that names the height range.
 */
const MAX_BLOCKS = 1000;

/**
 * The reason written to each gap row, so an operator can tell where it came
 * from. Built with `buildReceiptGapReason` so the repair job recognises the
 * block as waiting for receipts and leaves it alone while receipt fetching is
 * switched off, instead of rewriting it without them.
 */
const GAP_REASON = buildReceiptGapReason(
    'the block was stored before block sync recorded a gap for a short receipt answer (migration 005)'
);

/**
 * Stored blocks whose newest row has transactions but no receipts, oldest
 * first, each with the provider that stored it. One more than the limit is
 * requested, which is how the caller knows the limit was passed without
 * counting every block.
 *
 * Filtered to the repair job's own window rather than the whole retention
 * period. The job reads only stored blocks whose `timestamp` is inside that
 * window, so a block older than it is never refetched however many gaps are
 * recorded. Counting those blocks against the limit would let the oldest
 * day, which may still hold a stretch stored with receipts switched off, stop
 * the migration recording the few blocks inside the window that do need them.
 */
const CANDIDATES_SQL = `
SELECT
    block_number,
    argMax(_provider, _ingested_at) AS provider
FROM ${BLOCK_TABLE}
WHERE timestamp >= now64(3) - INTERVAL {windowDays:UInt32} DAY
GROUP BY block_number
HAVING argMax(transaction_count, _ingested_at) > 0
   AND argMax(toUInt8(_receipts_fetched), _ingested_at) = 0
ORDER BY block_number ASC
LIMIT {limit:UInt32}`;

/** One block the migration found, as ClickHouse returns it. */
interface ICandidateRow {
    /** The block height. ClickHouse returns a 64-bit integer as a string. */
    block_number: string | number;
    /** The block source stamped on the block's newest row, such as `trongrid`. */
    provider: string;
}

export const migration: IMigration = {
    id: '005_record_gaps_for_blocks_without_receipts',
    description:
        'Record a tron._ingest_gap row for each stored block that has transactions but no receipts, so the ' +
        'chain data repair job fetches those blocks again. Records nothing when more than 1,000 blocks ' +
        'inside the repair job\'s window qualify, because that many almost always means receipts were ' +
        'switched off for part of that window. A long spell of TronGrid failing to serve receipts looks ' +
        'the same, and recording those blocks then needs a follow-up migration.',
    target: 'clickhouse',
    dependencies: [],

    /**
     * Find the stored blocks without receipts and record a gap for each, when
     * the tables exist and the count is small enough to be short answers.
     *
     * @param context - Supplies the ClickHouse connection the query and the
     *                  insert run on.
     * @returns Nothing; the change lives in ClickHouse.
     */
    async up(context: IMigrationContext): Promise<void> {
        const clickhouse = context.clickhouse;
        if (!clickhouse) {
            console.log(`${LOG_PREFIX} ClickHouse not configured — nothing to record`);
        } else {
            const tables = await clickhouse.query<{ name: string }>(
                'SELECT name FROM system.tables WHERE database = {db:String} AND name IN ({tables:Array(String)})',
                { db: CHAIN_DATA_DATABASE, tables: ['block', '_ingest_gap'] }
            );
            if (tables.length < 2) {
                console.log(`${LOG_PREFIX} ${BLOCK_TABLE} and ${GAP_TABLE} do not both exist yet — nothing to record`);
            } else {
                const candidates = await clickhouse.query<ICandidateRow>(
                    CANDIDATES_SQL,
                    { limit: MAX_BLOCKS + 1, windowDays: CHAIN_DATA_REPAIR_WINDOW_DAYS }
                );
                if (candidates.length === 0) {
                    console.log(`${LOG_PREFIX} Every stored block with transactions inside the repair job's window has its receipts — nothing to record`);
                } else if (candidates.length > MAX_BLOCKS) {
                    console.log(
                        `${LOG_PREFIX} More than ${MAX_BLOCKS} stored blocks inside the repair job's window have no receipts, so nothing was recorded. ` +
                        'That many almost always means receipts were switched off for part of that window, and those ' +
                        'blocks are deliberately not refetched. A long spell of TronGrid failing to serve receipts looks the ' +
                        'same here, and this migration cannot tell the two apart. It does not run again, so recording those ' +
                        'blocks afterwards needs a follow-up migration naming the height range'
                    );
                } else {
                    const recordedAt = formatClickHouseDateTime64Utc(new Date());
                    await clickhouse.insert(GAP_TABLE, candidates.map(row => ({
                        block_number: Number(row.block_number),
                        reason: GAP_REASON,
                        recorded_at: recordedAt,
                        _provider: row.provider
                    })), { synchronous: true });
                    console.log(
                        `${LOG_PREFIX} Recorded a gap for ${candidates.length} stored blocks without receipts ` +
                        `(${Number(candidates[0].block_number)} to ${Number(candidates[candidates.length - 1].block_number)}); ` +
                        'the chain data repair job refetches them while receipt fetching is switched on'
                    );
                }
            }
        }
    }
};
