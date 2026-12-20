import type { ITransactionDetail } from './ITransactionDetail.js';

/**
 * Read-through lookup of full transaction detail by id.
 *
 * Backed by a permanent cache (`core_transaction_details`) that keeps the
 * block provider's two replies for each transaction, the signed transaction
 * and its receipt, so nothing the chain recorded is lost. A cache hit is an
 * indexed local read; a miss fetches both replies, persists them, and returns
 * the decoded detail. Because a confirmed transaction is immutable, the cache
 * never goes stale.
 *
 * Published on the service registry as `'transaction-details'`. Consume via
 * `services.get<ITransactionDetailService>('transaction-details')`.
 *
 * A cache miss performs network calls to the provider, so a lookup can fail.
 * Null means only that the provider has no transaction with that id. A failed
 * request rejects instead, so a caller never reports an outage as a missing
 * transaction, and only a complete record is ever cached.
 */
export interface ITransactionDetailService {
    /**
     * Resolve a single transaction by id. Returns null when the provider has
     * no transaction with that id. Rejects when a provider request fails, and
     * when the provider has served only part of a transaction included in the
     * last few seconds, which a retry shortly afterwards resolves.
     *
     * @param txId - Transaction hash.
     */
    getTransactionById(txId: string): Promise<ITransactionDetail | null>;

    /**
     * Resolve many transactions by id in one call. Returns only the
     * transactions that resolved; the result may be shorter than the input and
     * its order is not guaranteed to match. Map by `txId` if alignment matters.
     * A transaction the provider has served only part of is left out. Rejects
     * when a provider request fails.
     *
     * @param txIds - Transaction hashes.
     */
    getTransactionsByIds(txIds: string[]): Promise<ITransactionDetail[]>;
}
