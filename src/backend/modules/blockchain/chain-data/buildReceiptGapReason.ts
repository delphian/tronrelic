/**
 * @fileoverview The reason text that marks a `tron._ingest_gap` row as "this
 * stored block is waiting for its receipts".
 *
 * The gap table records two different things about a stored block. One is a
 * write that failed part of the way, which a refetch repairs however the
 * receipts switch is set. The other is a block stored without its receipts
 * while the switch was on, which a refetch repairs only while receipts can be
 * fetched. The chain data repair job has to tell them apart, because
 * refetching the second kind with the switch off writes the block again
 * without receipts, and that newer block row makes the gap look repaired.
 *
 * The table has no column for the kind of gap, and adding one would need a
 * schema change on every deployment before the writer could record a gap
 * again. So the kind is carried at the start of the reason text. Every writer
 * of a receipt gap builds its reason here, and the repair job matches on the
 * same prefix.
 *
 * @module backend/modules/blockchain/chain-data/buildReceiptGapReason
 */

/**
 * How every receipt gap's reason starts. The repair job's query matches gap
 * rows on it, so changing it stops the job recognising rows already recorded.
 */
export const RECEIPT_GAP_REASON_PREFIX = 'receipts missing: ';

/**
 * Build the reason for a gap row that says a stored block is waiting for its
 * receipts.
 *
 * A reason written by hand would not carry the prefix, and the repair job
 * would then treat the block as an ordinary partial write and could clear the
 * gap by rewriting the block without receipts.
 *
 * @param detail - What happened, for an operator reading the gap table, such
 *                 as how many receipts came back.
 * @returns The reason to store, starting with {@link RECEIPT_GAP_REASON_PREFIX}.
 */
export function buildReceiptGapReason(detail: string): string {
    return `${RECEIPT_GAP_REASON_PREFIX}${detail}`;
}
