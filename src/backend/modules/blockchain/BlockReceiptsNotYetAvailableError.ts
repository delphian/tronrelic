/**
 * @fileoverview The error `TronGridClient` raises inside its own retry when
 * TronGrid answers a receipts request successfully but sends fewer receipts
 * than the block has transactions.
 *
 * Why it exists: TronGrid spreads requests across several nodes, and the node
 * that served a block can be a few seconds ahead of the node asked for that
 * block's receipts. A node that does not hold the block yet replies with HTTP
 * 200 and an empty list. That reply is not a network error, so the transport
 * retry never fires, and accepting it stores the block without its energy,
 * fee, log, and internal transaction rows. A distinct error type lets the
 * client retry this one case on its own short schedule, separately from
 * network failures.
 *
 * Facts about the upstream reply:
 * - A node that does not hold the block answers `[]`.
 * - A block with no transactions answers `{}`.
 * - java-tron reports some failures as HTTP 200 with an `{"Error": ...}` body.
 */

import type { TronGridTransactionInfo } from './tron-grid.client.js';

/**
 * Thrown when a successful receipts reply holds fewer receipts than the block
 * has transactions, meaning the node that answered has not served them yet.
 *
 * It carries the short answer, because receipts are enrichment: when the
 * retries run out the client still returns what arrived, so the block is
 * committed rather than failed.
 */
export class BlockReceiptsNotYetAvailableError extends Error {
    /** The block whose receipts came back short. */
    readonly blockNumber: number;

    /** How many transactions the block holds, which is how many receipts a full answer has. */
    readonly expectedCount: number;

    /** The receipts that did arrive, possibly none. */
    readonly receipts: TronGridTransactionInfo[];

    /** The text of an `{"Error": ...}` body, when the reply carried one. */
    readonly upstreamError: string | null;

    /**
     * Record what was asked for and what arrived, so the retry's log lines and
     * the caller's fallback both read from one place.
     *
     * @param blockNumber - The block whose receipts were requested, so a log
     *                      line names the height an operator needs to check.
     * @param expectedCount - The block's transaction count, which the answer
     *                        fell short of.
     * @param receipts - The receipts that arrived, kept so the caller can still
     *                   return them once the retries run out.
     * @param upstreamError - The reply's own error text when it carried one, so
     *                        a node failure can be told from a node that is behind.
     */
    constructor(
        blockNumber: number,
        expectedCount: number,
        receipts: TronGridTransactionInfo[],
        upstreamError: string | null
    ) {
        super(
            `TronGrid has not served every receipt for block ${blockNumber} yet (${expectedCount} expected)`
            + (upstreamError ? `: ${upstreamError}` : '')
        );
        this.name = 'BlockReceiptsNotYetAvailableError';
        this.blockNumber = blockNumber;
        this.expectedCount = expectedCount;
        this.receipts = receipts;
        this.upstreamError = upstreamError;
    }
}
