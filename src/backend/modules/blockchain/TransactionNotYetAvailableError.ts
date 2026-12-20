/**
 * @fileoverview The error `TransactionDetailService` throws when the node
 * returns only one of a transaction's two parts.
 *
 * Why it exists: a transaction lookup needs the signed transaction and its
 * receipt, which come from two separate TronGrid calls. TronGrid spreads
 * requests across nodes that can be a few seconds apart, so for a transaction
 * a few seconds old one call can find it while the other answers with an
 * empty object. That is not "no such transaction", and it is not a complete
 * record either. Caching it would store a record with no block number, fee,
 * or time for good, and reporting it as not found would tell the caller a
 * real transaction does not exist. A distinct error type lets a caller report
 * it as worth retrying in a few seconds.
 */

/**
 * Thrown when one of a transaction's two parts came back and the other did
 * not, meaning the transaction exists but the node has not served all of it.
 *
 * Callers can match it with `instanceof` to tell it apart from a transport
 * failure, since this case clears up by itself within seconds.
 */
export class TransactionNotYetAvailableError extends Error {
    /** The transaction id the node served only part of. */
    readonly txId: string;

    /**
     * Record which transaction was incomplete, so the error message and any
     * log line built from it name the id an operator needs to check.
     *
     * @param txId - The id that came back half-served, carried on the error so
     *               a caller does not have to thread it through separately.
     */
    constructor(txId: string) {
        super(`TronGrid has served only part of transaction ${txId} so far`);
        this.name = 'TransactionNotYetAvailableError';
        this.txId = txId;
    }
}
