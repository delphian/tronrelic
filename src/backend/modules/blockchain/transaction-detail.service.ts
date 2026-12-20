/**
 * Read-through cache of full transaction detail, keyed by transaction id.
 *
 * A confirmed TRON transaction is immutable, so it is cached permanently in
 * `core_transaction_details`. The cache keeps the provider's two replies, the
 * signed transaction and its receipt, exactly as they arrived, and
 * `buildTransactionDetail` decodes them on every read. Keeping the replies
 * rather than a decoded record means nothing the chain recorded is lost, and
 * a field the decoder learns later reaches every transaction already cached.
 *
 * Only a complete pair is cached. When the provider returns one part and not
 * the other, the lookup throws `TransactionNotYetAvailableError` and stores
 * nothing. A provider failure propagates as an error rather than as null, so
 * no caller mistakes an outage for a missing transaction. A cached document
 * without both replies, which is the shape older versions stored, is treated
 * as a miss and replaced.
 *
 * Published on the service registry as `'transaction-details'`. Singleton with
 * injected resources (database + provider).
 */
import type { IDatabaseService, ITransactionDetail, ITransactionDetailService } from '@/types';
import { logger } from './logger.js';
import { TronGridClient, type TronGridTransaction, type TronGridTransactionInfo } from './tron-grid.client.js';
import { buildTransactionDetail } from './buildTransactionDetail.js';
import { TransactionNotYetAvailableError } from './TransactionNotYetAvailableError.js';

/** Permanent cache collection for resolved transaction detail. */
const COLLECTION = 'core_transaction_details';

/** A TRON transaction id is a 64-character hex hash. Guards the public contract. */
const TXID_PATTERN = /^[0-9a-fA-F]{64}$/;

/**
 * Max cache misses filled concurrently per chunk. Each miss issues two provider
 * requests, and the provider's request queue is shared (with the sync pipeline)
 * and capped, so 25 keeps in-flight requests (≤50) well under that ceiling.
 */
const FILL_CHUNK_SIZE = 25;

/**
 * Stored cache document: the provider's two replies as they arrived. Both are
 * optional on read, because a document written by an older version holds a
 * decoded summary instead and must be recognised as incomplete.
 */
interface ICachedTransaction {
    txId: string;
    /** The `/wallet/gettransactionbyid` reply. */
    transaction?: TronGridTransaction;
    /** The `/wallet/gettransactioninfobyid` reply. */
    receipt?: TronGridTransactionInfo;
    /** When the pair was cached, for an operator reading the collection. */
    cachedAt?: Date;
}

/**
 * What one provider fetch found. A missing transaction and a half-served one
 * call for different answers, so they are kept apart rather than both
 * collapsing into null.
 */
type FetchOutcome =
    | { status: 'found'; transaction: ITransactionDetail }
    | { status: 'not-found' }
    | { status: 'incomplete' };

/** The transactions a lookup resolved, plus the ids the provider served only part of. */
interface IResolvedTransactions {
    transactions: ITransactionDetail[];
    incomplete: string[];
}

/**
 * Lazily-populated, permanent transaction-detail lookup service.
 */
export class TransactionDetailService implements ITransactionDetailService {
    private static instance: TransactionDetailService | null = null;

    private readonly logger = logger.child({ service: 'transaction-detail' });

    /** Inject the cache's database and the block provider that fills cache misses. */
    private constructor(
        private readonly database: IDatabaseService,
        private readonly provider: TronGridClient
    ) {}

    /**
     * Wire dependencies and create the singleton on first call. Subsequent
     * calls are ignored so the instance and its resources stay stable.
     *
     * @param database - Core database service.
     * @param provider - Block provider (TronGrid today).
     */
    public static setDependencies(database: IDatabaseService, provider: TronGridClient): void {
        if (!TransactionDetailService.instance) {
            TransactionDetailService.instance = new TransactionDetailService(database, provider);
        }
    }

    /**
     * Retrieve the singleton. Throws if `setDependencies` has not run.
     */
    public static getInstance(): TransactionDetailService {
        if (!TransactionDetailService.instance) {
            throw new Error('TransactionDetailService.setDependencies() must be called before getInstance()');
        }
        return TransactionDetailService.instance;
    }

    /**
     * Create the cache indexes. Idempotent — safe to call once at bootstrap.
     * `txId` is the unique lookup and dedup key. The two address indexes cover
     * the summary fields of documents older versions stored; the reply pairs
     * stored now carry no such fields, so nothing reads them.
     */
    public async ensureIndexes(): Promise<void> {
        await this.database.createIndex(COLLECTION, { txId: 1 }, { unique: true });
        await this.database.createIndex(COLLECTION, { 'from.address': 1 });
        await this.database.createIndex(COLLECTION, { 'to.address': 1 });
    }

    /**
     * Resolve a single transaction, cache-first.
     *
     * @param txId - Transaction hash.
     * @returns The transaction, or null when the provider has no transaction
     *   with that id.
     * @throws TransactionNotYetAvailableError when the provider returned only
     *   part of the transaction, which clears up within seconds.
     * @throws The provider's error when a request failed, so a caller never
     *   reads an outage as a missing transaction.
     */
    public async getTransactionById(txId: string): Promise<ITransactionDetail | null> {
        const { transactions, incomplete } = await this.resolve([txId]);
        if (incomplete.length > 0) {
            throw new TransactionNotYetAvailableError(txId);
        }
        return transactions[0] ?? null;
    }

    /**
     * Resolve many transactions, cache-first. Returns the transactions that
     * resolved, in no guaranteed order — map by `txId` if alignment matters.
     * An id the provider served only part of is left out and not cached. A
     * provider failure rejects the whole call rather than returning a shorter
     * list that would hide it.
     *
     * @param txIds - Transaction hashes (duplicates are de-duplicated).
     * @returns Resolved transactions.
     */
    public async getTransactionsByIds(txIds: string[]): Promise<ITransactionDetail[]> {
        const { transactions } = await this.resolve(txIds);
        return transactions;
    }

    /**
     * Shared lookup behind both public methods. Reads all cache hits in one
     * indexed `$in` query and decodes them, then fills only the misses from
     * the provider concurrently, and reports the half-served ids separately so
     * the single-id method can say so instead of returning null.
     *
     * @param txIds - Transaction hashes; malformed ids are dropped and
     *   duplicates collapsed.
     * @returns The resolved transactions and the ids the provider served only
     *   part of.
     */
    private async resolve(txIds: string[]): Promise<IResolvedTransactions> {
        const resolved: IResolvedTransactions = { transactions: [], incomplete: [] };
        const unique = [...new Set(txIds)].filter(id => id && TXID_PATTERN.test(id));

        if (unique.length > 0) {
            const cached = await this.database.find<ICachedTransaction>(COLLECTION, { txId: { $in: unique } });
            const found = new Set<string>();
            const stale: string[] = [];
            for (const doc of cached) {
                const detail = doc.transaction && doc.receipt ? buildTransactionDetail(doc.transaction, doc.receipt) : null;
                if (detail) {
                    resolved.transactions.push(detail);
                    found.add(doc.txId);
                } else {
                    stale.push(doc.txId);
                }
            }

            // A document without both replies was written by an older version
            // and holds only a summary. Remove it so the fill below can store
            // the complete pair under the unique txId index.
            if (stale.length > 0) {
                await this.database.deleteMany(COLLECTION, { txId: { $in: stale } });
            }

            // Fill misses in bounded chunks. Each miss issues two provider requests
            // against a shared, capped queue, so an unbounded fan-out would overflow
            // it (and starve the sync pipeline) on large batches.
            const missing = unique.filter(id => !found.has(id));
            for (let i = 0; i < missing.length; i += FILL_CHUNK_SIZE) {
                const chunk = missing.slice(i, i + FILL_CHUNK_SIZE);
                const outcomes = await Promise.all(chunk.map(id => this.fetchAndCache(id)));
                outcomes.forEach((outcome, index) => {
                    if (outcome.status === 'found') {
                        resolved.transactions.push(outcome.transaction);
                    } else if (outcome.status === 'incomplete') {
                        resolved.incomplete.push(chunk[index]);
                    }
                });
            }
        }

        return resolved;
    }

    /**
     * Fetch a transaction's signed form and receipt from the provider, cache
     * the pair, and report what was found.
     *
     * Only a pair holding both parts is cached, because the cache is permanent
     * and a transaction missing its receipt would be served without a block
     * number, fee, or time on every later lookup. A provider failure is not
     * caught here; it propagates to the caller.
     *
     * @param txId - Transaction hash missing from the cache.
     * @returns `found` with the decoded detail, `not-found` when the provider
     *   has neither part, or `incomplete` when it returned only one of them.
     */
    private async fetchAndCache(txId: string): Promise<FetchOutcome> {
        const [rawTx, info] = await Promise.all([
            this.provider.getTransactionById(txId),
            this.provider.getTransactionInfo(txId)
        ]);

        let outcome: FetchOutcome = { status: 'not-found' };
        if (rawTx && info) {
            const detail = buildTransactionDetail(rawTx, info);
            if (detail) {
                await this.persist({ txId: rawTx.txID, transaction: rawTx, receipt: info, cachedAt: new Date() });
                outcome = { status: 'found', transaction: detail };
            }
        } else if (rawTx || info) {
            this.logger.info(
                { txId, hasTransaction: Boolean(rawTx), hasReceipt: Boolean(info) },
                'Provider served only part of a transaction; not caching it'
            );
            outcome = { status: 'incomplete' };
        }
        return outcome;
    }

    /**
     * Cache a transaction's two replies. Write-once: a duplicate-key race (two
     * concurrent fills of the same id) is expected and ignored. Other write
     * failures are logged but not thrown — the lookup still returns its data.
     *
     * @param doc - The pair to store.
     */
    private async persist(doc: ICachedTransaction): Promise<void> {
        try {
            await this.database.insertOne(COLLECTION, { ...doc });
        } catch (error) {
            if ((error as { code?: number }).code !== 11000) {
                this.logger.warn({ error, txId: doc.txId }, 'Failed to cache transaction detail');
            }
        }
    }
}
