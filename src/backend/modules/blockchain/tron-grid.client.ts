import TronWeb from 'tronweb';
import { httpClient } from '../../lib/http-client.js';
import { env } from '../../config/env.js';
import { blockchainConfig } from '../../config/blockchain.js';
import { retry } from '../../lib/retry.js';
import { parseJsonExactIntegers } from '../../lib/parseJsonExactIntegers.js';
import { logger } from './logger.js';
import type { ITrc10, ITrc20TokenInfo, IActivatingTransaction, ITransactionReceipt } from '@/types';
import { decodeAbiDecimals, decodeAbiString } from './trc20-metadata.js';
import { BlockNotYetAvailableError } from './BlockNotYetAvailableError.js';
import { BlockReceiptsNotYetAvailableError } from './BlockReceiptsNotYetAvailableError.js';

/**
 * TRON's all-zero address (hex `41` followed by twenty zero bytes).
 *
 * `/wallet/triggerconstantcontract` requires an owner, but a view call only
 * simulates execution and signs nothing, so any address works. The zero
 * address is used because nobody holds its key, which makes it plain that the
 * call cannot act for a real account.
 */
const ZERO_ADDRESS = 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb';

/**
 * Parse a TronGrid response body with exact integers.
 *
 * Replaces axios's own JSON step for the endpoints whose int64 fields can pass
 * 2^53. An empty body is passed through unchanged, as axios does. A successful
 * response whose body is not JSON throws, which the request's retry treats as
 * a failed call.
 *
 * Axios runs this step on error responses too. A 429 or a 5xx from TronGrid's
 * edge often carries a plain-text or HTML body, and throwing there would
 * replace the axios error with a bare `SyntaxError` that has no `response`.
 * That would hide the HTTP status from `post()`'s rate-limit handling, from
 * the retry filter, and from the sync error report. So an error response whose
 * body is not JSON keeps its raw text instead.
 *
 * @param data - The raw response body, which is text because the request asks for `responseType: 'text'`.
 * @param _headers - The response headers axios passes to every transform; not needed here.
 * @param status - The HTTP status, used to tell a successful response that
 *                 must parse from an error response that may not.
 * @returns The parsed body, with integers beyond 2^53 as decimal strings, or
 *          the raw text of an error response that is not JSON.
 */
function parseExactResponseBody(data: unknown, _headers?: unknown, status?: number): unknown {
    let parsed: unknown = data;
    if (typeof data === 'string' && data.trim() !== '') {
        const isSuccess = status === undefined || (status >= 200 && status < 300);
        try {
            parsed = parseJsonExactIntegers(data);
        } catch (error) {
            if (isSuccess) {
                throw error;
            }
        }
    }
    return parsed;
}

/**
 * Axios request options that swap the default JSON parse for
 * {@link parseExactResponseBody}. Asking for text is what hands the parser the
 * body before any number has been rounded.
 */
const EXACT_INTEGER_RESPONSE = {
    responseType: 'text' as const,
    transformResponse: [parseExactResponseBody]
};

/**
 * How `getBlockByNumber()` retries a block TronGrid has not served yet.
 *
 * A node that answers a block request before it holds the block replies with an
 * empty body rather than an error. The block exists on the chain, because sync
 * never asks above the head TronGrid reported, so the gap closes within
 * seconds. Three retries at roughly 1, 2, and 4 seconds cover that delay. The
 * budget is deliberately smaller than the six transport retries: the worker
 * fetches one block at a time, so a block TronGrid cannot serve for longer
 * stalls every fetch behind it, and the backfill queue is the better place to
 * wait.
 */
const BLOCK_NOT_YET_AVAILABLE_RETRY = {
    retries: 3,
    delayMs: 1000,
    factor: 2
};

/**
 * How `getTransactionInfoByBlockNum()` retries receipts TronGrid has not served yet.
 *
 * A node asked for the receipts of a block it does not hold yet replies with
 * HTTP 200 and an empty list rather than an error. It is the same lag between
 * nodes that {@link BLOCK_NOT_YET_AVAILABLE_RETRY} waits out for the block
 * itself, and it costs the same when it lasts, because the worker fetches one
 * block at a time and every retry stalls the fetches behind it. So the two
 * share one schedule, and a change to it applies to both.
 */
const RECEIPTS_NOT_YET_AVAILABLE_RETRY = BLOCK_NOT_YET_AVAILABLE_RETRY;

/**
 * Count the receipts in a reply that can be joined back to a transaction.
 *
 * Block sync joins receipts to transactions by `id`, so an entry without one,
 * or a second entry for the same transaction, does not make the answer any more
 * complete. Counting distinct ids keeps this check the same as the join.
 *
 * @param infos - The receipts as TronGrid returned them.
 * @returns How many distinct transactions the receipts cover.
 */
function countJoinableReceipts(infos: readonly TronGridTransactionInfo[]): number {
    const ids = new Set<string>();
    for (const info of infos) {
        if (info?.id) {
            ids.add(info.id);
        }
    }
    return ids.size;
}

/**
 * Read the error text out of a successful reply that carried one.
 *
 * java-tron reports some failures as HTTP 200 with an `{"Error": ...}` body.
 * That body is not a receipt list, so it counts as a short answer either way,
 * but logging its text is what tells a failing node from one that is behind.
 *
 * @param response - The parsed reply body, of any shape.
 * @returns The error text, or null when the reply carried none.
 */
function readUpstreamError(response: unknown): string | null {
    let message: string | null = null;
    if (response !== null && typeof response === 'object' && !Array.isArray(response)) {
        const text = (response as { Error?: unknown }).Error;
        if (text !== undefined && text !== null) {
            message = String(text).slice(0, 500);
        }
    }
    return message;
}

/**
 * Build the log fields for a short receipts answer.
 *
 * The retry warning and the final warning describe the same shortfall, so both
 * take their fields from here and an operator reads the same names on each.
 *
 * @param error - What the retry was handed. Only a
 *                {@link BlockReceiptsNotYetAvailableError} carries the counts;
 *                anything else yields the block number alone.
 * @param blockNumber - The block the request was for, so the line names it
 *                      whatever the error turns out to be.
 * @returns The block, how many receipts were expected and received, and the
 *          reply's own error text when it carried one.
 */
function describeReceiptShortfall(error: unknown, blockNumber: number): Record<string, unknown> {
    let fields: Record<string, unknown> = { blockNumber };
    if (error instanceof BlockReceiptsNotYetAvailableError) {
        fields = {
            blockNumber,
            transactionCount: error.expectedCount,
            receiptCount: countJoinableReceipts(error.receipts),
            upstreamError: error.upstreamError
        };
    }
    return fields;
}

/**
 * Keep whichever short answer covers more transactions.
 *
 * TronGrid spreads the retries across several nodes, so an attempt can answer
 * emptier than an earlier one, or fail outright. The receipts that did arrive
 * are enrichment the caller writes onto its transaction documents and hands to
 * observers, and nothing fetches them again for either, so an attempt must
 * never cost the call receipts an earlier one already served.
 *
 * @param best - The fullest receipts any earlier attempt returned.
 * @param error - What the attempt that just failed threw. Only a
 *                {@link BlockReceiptsNotYetAvailableError} carries receipts; a
 *                transport failure carries none and leaves `best` as it is.
 * @returns The list covering more distinct transactions.
 */
function selectBetterReceipts(
    best: TronGridTransactionInfo[],
    error: unknown
): TronGridTransactionInfo[] {
    let result = best;
    if (error instanceof BlockReceiptsNotYetAvailableError
        && countJoinableReceipts(error.receipts) > countJoinableReceipts(best)) {
        result = error.receipts;
    }
    return result;
}

/**
 * Raw TRC10 asset-issue record as TronGrid returns it from
 * `/wallet/getassetissuebyid` and `/wallet/getassetissuebyaccount`.
 *
 * Text fields (`name`, `abbr`, `description`, `url`) arrive hex-encoded and the
 * owner address arrives hex; the mapper to {@link ITrc10} owns all decoding so
 * nothing outside this client sees the wire shape.
 */
interface TronGridAssetIssue {
    id?: string | number;
    owner_address?: string;
    name?: string;
    abbr?: string;
    description?: string;
    url?: string;
    total_supply?: number;
    precision?: number;
    trx_num?: number;
    num?: number;
    start_time?: number;
    end_time?: number;
    frozen_supply?: Array<{ frozen_amount?: number; frozen_days?: number }>;
    free_asset_net_limit?: number;
    public_free_asset_net_limit?: number;
    vote_score?: number;
}

const tronWeb = new TronWeb({
    fullHost: 'https://api.trongrid.io'
});

const BASE_URL = 'https://api.trongrid.io';

// Minimum delay between requests (milliseconds)
const REQUEST_THROTTLE_MS = 200;

/**
 * Tolerance for the account `create_time` vs activating-transaction
 * `block_timestamp` comparison in {@link TronGridClient.getActivatingTransaction}.
 *
 * Why a tolerance is needed at all: `create_time` is not the activating
 * transaction's own timestamp. Every activation path in java-tron stamps the new
 * account with `latestBlockHeaderTimestamp`, and a block's own header timestamp
 * is not saved until after its transactions have executed — so a transaction in
 * block N writes the timestamp of block N-1. `create_time` therefore sits
 * exactly one block interval (3000 ms) before the `block_timestamp` the v1 feed
 * reports for that same transaction. A strict `block_timestamp > create_time`
 * comparison rejects every ordinary wallet on that offset alone. Measured on 45
 * mainnet accounts the gap was 3000 ms in 44 cases.
 *
 * Why three blocks rather than one: a missed block slot widens the gap to 6000
 * or 9000 ms without making the activation any less genuine, because the stamp
 * comes from whatever the previous block header said. Three blocks covers that.
 *
 * Why not wider: this window is the width of the hole left in the guard, and a
 * contract-created account is routinely acted on within seconds of being
 * created, so a minute-wide tolerance accepts that later, unrelated sender as
 * the activator — exactly the false edge the check exists to reject. The
 * timestamp test is deliberately not the only test for that reason; see
 * {@link ACCOUNT_CREATING_CONTRACT_TYPES}.
 */
const ACTIVATION_CREATE_TIME_SKEW_MS = 9_000;

// Collect all available API keys
function getApiKeys(): string[] {
    const keys: string[] = [];
    if (env.TRONGRID_API_KEY) keys.push(env.TRONGRID_API_KEY);
    if (env.TRONGRID_API_KEY_2) keys.push(env.TRONGRID_API_KEY_2);
    if (env.TRONGRID_API_KEY_3) keys.push(env.TRONGRID_API_KEY_3);
    return keys;
}

// Global state for rate limiting (shared across all instances)
let lastRequestTime = 0;
let currentKeyIndex = 0;
const availableKeys = getApiKeys();

// Request queue to ensure truly serial execution across all callers
let requestQueue = Promise.resolve();

// Queue size tracking to prevent unbounded growth
let queueSize = 0;
const MAX_QUEUE_SIZE = 100;

// Log configuration on module load
if (availableKeys.length > 0) {
    logger.info(
        {
            keyCount: availableKeys.length,
            throttleMs: REQUEST_THROTTLE_MS
        },
        'TronGrid client initialized with rate limiting'
    );
} else {
    logger.warn('No TronGrid API keys configured - requests may be rate limited');
}

/**
 * A java-tron int64 field as the block endpoints deliver it: a number, or its
 * exact decimal text when the value is beyond 2^53. See
 * {@link parseJsonExactIntegers}. Only fields that can realistically pass 2^53
 * — amounts, and times or limits the signer chooses — are typed this way.
 */
export type TronGridInt64 = number | string;

export interface TronGridContract {
    parameter: {
        /** Contract fields; an int64 amount in here can be a decimal string (see {@link TronGridInt64}). */
        value: Record<string, unknown>;
        type_url?: string;
    };
    type: string;
    /** Permission ID used to authorize this transaction (0=owner, 1=witness, 2=active, 3+=custom) */
    Permission_id?: number;
}

export interface TronGridTransaction {
    txID: string;
    raw_data: {
        /** Chosen by the signer and not checked by java-tron, so it can be any int64. */
        timestamp: TronGridInt64;
        ref_block_hash: string;
        ref_block_bytes: string;
        /** Rarely set; java-tron omits it at its default of zero. */
        ref_block_num?: TronGridInt64;
        /** When the transaction stops being acceptable, in epoch milliseconds. */
        expiration?: TronGridInt64;
        contract: TronGridContract[];
        data?: string;
        fee_limit?: TronGridInt64;
    };
    raw_data_hex?: string;
    /**
     * ECDSA signature(s) over sha256(raw_data) — which equals the txID, so
     * the signer is recoverable from `txID` + this field alone. Multi-signed
     * transactions carry one entry per signer.
     */
    signature?: string[];
    ret?: Array<{ contractRet: string; fee: number }>;
    /**
     * Hex address of the contract a `CreateSmartContract` deploys. java-tron's
     * HTTP API derives it from the transaction and adds it beside `raw_data`,
     * so it is present without the receipt. Absent for every other type.
     */
    contract_address?: string;
}

export interface TronGridTransactionInfo {
    id: string;
    fee: number;
    blockNumber: number;
    blockTimeStamp: number;
    receipt?: {
        energy_usage?: number;
        energy_usage_total?: number;
        energy_fee?: number;
        origin_energy_usage?: number;
        energy_penalty_total?: number;
        net_usage?: number;
        net_fee?: number;
        result?: string;
    };
    contractResult?: string[];
    contract_address?: string;
    log?: ITransactionReceipt['log'];
    internal_transactions?: Array<Record<string, unknown>>;
    assetIssueID?: string;
    result?: string;
    resMessage?: string;
    withdraw_amount?: TronGridInt64;
    unfreeze_amount?: TronGridInt64;
    withdraw_expire_amount?: TronGridInt64;
    packingFee?: number;
    /** java-tron's JSON renders this protobuf map as `{ key, value }` pairs. */
    cancel_unfreezeV2_amount?: Array<{ key: string; value: TronGridInt64 }>;
    exchange_received_amount?: TronGridInt64;
    exchange_inject_another_amount?: TronGridInt64;
    exchange_withdraw_another_amount?: TronGridInt64;
    exchange_id?: number;
    shielded_transaction_fee?: number;
    orderId?: string;
    orderDetails?: unknown[];
}

export interface TronGridBlock {
    blockID: string;
    block_header: {
        raw_data: {
            number: number;
            timestamp: number;
            parentHash: string;
            witness_address: string;
            witness_signature?: string;
            account_state_root?: string;
            transactions_root?: string;
            /** java-tron's field names for the header's roots and version, as `getblockbynum` returns them. */
            txTrieRoot?: string;
            accountStateRoot?: string;
            version?: number;
            witness_id?: number;
        };
        witness_signature: string;
    };
    transactions?: TronGridTransaction[];
    txTrieRoot?: string;
    size?: number;
}

/**
 * Get next API key using round-robin rotation
 */
function getNextApiKey(): string | undefined {
    if (availableKeys.length === 0) {
        return undefined;
    }

    const key = availableKeys[currentKeyIndex];
    currentKeyIndex = (currentKeyIndex + 1) % availableKeys.length;
    return key;
}

/**
 * Build headers with rotating API key
 */
function buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = {};
    const apiKey = getNextApiKey();
    if (apiKey) {
        headers['TRON-PRO-API-KEY'] = apiKey;
    }
    return headers;
}

/**
 * Enqueue a request to ensure serial execution with rate limiting
 * This creates a true queue where each request waits for all previous requests to complete
 * Throws an error if queue exceeds MAX_QUEUE_SIZE to prevent unbounded growth
 */
async function enqueueRequest<T>(requestFn: () => Promise<T>): Promise<T> {
    // Check queue size limit to prevent unbounded growth
    if (queueSize >= MAX_QUEUE_SIZE) {
        const error = new Error(
            `TronGrid request queue is full (${queueSize}/${MAX_QUEUE_SIZE}). ` +
            'System is overloaded or rate limiting is too aggressive. Rejecting new requests.'
        );
        logger.error({ queueSize, maxQueueSize: MAX_QUEUE_SIZE }, 'TronGrid request queue overflow');
        throw error;
    }

    // Increment queue size
    queueSize++;

    // Chain this request after all previous requests
    const previousQueue = requestQueue;

    // Create a new promise for this request
    let resolveRequest: (value: T) => void;
    let rejectRequest: (error: unknown) => void;

    const currentRequest = new Promise<T>((resolve, reject) => {
        resolveRequest = resolve;
        rejectRequest = reject;
    });

    // Update the queue to wait for this request to complete
    requestQueue = currentRequest.then(() => {}, () => {});

    // Wait for all previous requests, then execute this one
    previousQueue.then(async () => {
        try {
            // Enforce minimum delay since last request
            const now = Date.now();
            const timeSinceLastRequest = now - lastRequestTime;

            if (timeSinceLastRequest < REQUEST_THROTTLE_MS) {
                const delayNeeded = REQUEST_THROTTLE_MS - timeSinceLastRequest;
                await new Promise(resolve => setTimeout(resolve, delayNeeded));
            }

            // Execute the actual request
            const result = await requestFn();

            // Update timestamp after request completes
            lastRequestTime = Date.now();

            // Decrement queue size on success
            queueSize--;

            resolveRequest!(result);
        } catch (error) {
            lastRequestTime = Date.now();

            // Decrement queue size on error
            queueSize--;

            rejectRequest!(error);
        }
    }).catch(error => {
        // If previous request failed, still execute this one
        // But decrement queue size
        queueSize--;
        rejectRequest!(error);
    });

    return currentRequest;
}

export interface TronGridEvent {
    event_name: string;
    contract_address?: string;
    result?: Record<string, unknown>;
    transaction_id: string;
    /** Ordinal of this log within its parent transaction — the protocol `log_index`. */
    event_index?: number;
    /** Including block height. */
    block_number?: number;
    /** Block execution time in epoch milliseconds. */
    block_timestamp?: number;
}

export interface TronGridAccountResourceResponse {
    TotalEnergyLimit: number;
    TotalEnergyWeight: number;
    TotalNetLimit: number;
    TotalNetWeight: number;
    EnergyLimit?: number;
    EnergyUsage?: number;
    NetLimit?: number;
    NetUsage?: number;
    freeNetLimit?: number;
    freeNetUsed?: number;
}

/**
 * TronGrid's `/wallet/getchainparameters` response: protocol settings chosen by
 * governance proposals, such as `getEnergyFee`, each as a key and value pair.
 */
export interface TronGridChainParametersResponse {
    chainParameter: Array<{
        key: string;
        value: number;
    }>;
}

/**
 * One Super Representative candidate from `/wallet/listwitnesses`. TronGrid
 * returns every candidate, elected or not, with addresses in hex whatever the
 * `visible` flag says.
 */
export interface TronGridWitness {
    /** Hex address starting with 41. */
    address: string;
    /** Votes the candidate holds; absent when it holds none. */
    voteCount?: number;
    /** The URL or name the candidate registered. */
    url?: string;
    /** True while the candidate is one of the block producers. */
    isJobs?: boolean;
}

export interface TronGridEnergyPricePoint {
    time: string;
    price: number;
}

export interface TronGridDelegatedAccountIndexResponse {
    toAccounts?: Array<string | { toAddress?: string }>;
}

export interface TronGridDelegatedResourceEntry {
    from?: string;
    fromAddress?: string;
    to?: string;
    toAddress?: string;
    frozen_balance_for_energy?: number;
    expire_time_for_energy?: number;
    frozen_balance_for_bandwidth?: number;
    expire_time_for_bandwidth?: number;
}

export interface TronGridDelegatedResourceResponse {
    delegatedResource?: TronGridDelegatedResourceEntry[];
}

export interface TronGridAccountPermission {
    id: number;
    permission_name?: string;
    threshold?: number;
    keys?: Array<{
        address: string;
        weight: number;
    }>;
}

export interface TronGridAccountResponse {
    address?: string;
    /** `'Contract'` for a deployed smart contract; absent for an ordinary account. */
    type?: string;
    balance?: number;
    create_time?: number;
    active_permission?: TronGridAccountPermission[];
    owner_permission?: TronGridAccountPermission;
    /**
     * Stake 2.0 staked balances. Each entry's `type` is `'ENERGY'` or
     * `'BANDWIDTH'`; TronGrid omits `type` for the bandwidth entry, so an absent
     * type means bandwidth. `amount` is in sun.
     */
    frozenV2?: Array<{ type?: string; amount?: number }>;
    /**
     * Stake 2.0 pending unstake operations. `unfreeze_amount` (sun) is locked
     * until `unfreeze_expire_time` (epoch ms); summed, this is the unstaking queue.
     */
    unfrozenV2?: Array<{ type?: string; unfreeze_amount?: number; unfreeze_expire_time?: number }>;
    /** Current Super Representative vote allocations. */
    votes?: Array<{ vote_address?: string; vote_count?: number }>;
    /**
     * TRC20 balances as an array of single-entry `{ contractAddress: rawBalance }`
     * objects (TronGrid's wire shape), the raw balance a decimal string.
     */
    trc20?: Array<Record<string, string>>;
    /**
     * TRX (sun) this account froze for bandwidth but delegated OUT to another
     * address to use. Still this account's own stake — it counts toward its
     * net worth and its own TRON Power/votes — TronGrid just excludes it from
     * `frozenV2` once delegated out. Mirrors protobuf
     * `Account.delegated_frozenV2_balance_for_bandwidth`.
     */
    delegated_frozenV2_balance_for_bandwidth?: number;
    /** Nested per protobuf `Account.account_resource`; carries the energy-side delegated-out counterpart. */
    account_resource?: {
        /**
         * TRX (sun) this account froze for energy but delegated OUT to
         * another address. Same ownership semantics as the bandwidth field above.
         */
        delegated_frozenV2_balance_for_energy?: number;
    };
}

/**
 * Minimal shape of the v1 `/accounts/{address}/transactions` response consumed
 * when resolving an activator — only the oldest row's owner, id, timestamp, and
 * contract type are read, so the rest of TronGrid's envelope is intentionally
 * left untyped.
 */
interface IAccountTransactionsResponse {
    data?: Array<{
        txID: string;
        block_timestamp: number;
        raw_data?: {
            contract?: Array<{
                type?: string;
                parameter?: { value?: { owner_address?: string; to_address?: string } };
            }>;
        };
    }>;
}

/**
 * Minimal internal-transaction envelope, typed to the fields the activator
 * fallback reads. Declared locally for the same reason as
 * {@link IAccountTransactionsResponse} — and deliberately not imported from the
 * account-history module, which keeps its own richer copy: a cross-module type
 * import would couple this transport to one of its consumers.
 *
 * Addresses arrive as 41-prefixed hex. `data.rejected` marks an internal
 * transfer whose execution reverted — it moved no value and so activated
 * nothing.
 */
interface IAccountInternalTransactionsResponse {
    data?: Array<{
        internal_tx_id?: string;
        tx_id?: string;
        block_timestamp?: number;
        from_address?: string;
        to_address?: string;
        data?: {
            note?: string;
            rejected?: boolean;
            call_value?: Record<string, number | string>;
        };
    }>;
}

/**
 * Contract type reported for an edge resolved from the internal-transactions
 * feed. An internal transfer carries no protocol contract type of its own — the
 * enclosing transaction's type describes the call, not the value move — so this
 * synthetic label tells consumers (and the ladder UI that prints it) that the
 * hop came from TVM-level execution rather than a signed top-level contract.
 */
export const INTERNAL_ACTIVATION_CONTRACT_TYPE = 'InternalTransaction';

/**
 * Page size for the internal-transactions activator lookup. The activating
 * transfer is the oldest inbound one, but the feed also carries outbound and
 * reverted rows, so `limit: 1` could land on a row that is not a usable edge.
 * A small page gives the scan something to skip past at the cost of a single
 * request; an account whose first rows are all unusable is treated as
 * unresolvable rather than paged further, because the climb must stay bounded
 * against the shared TronGrid budget.
 */
const INTERNAL_ACTIVATION_SCAN_LIMIT = 20;

/**
 * Contract types that can bring a new account into existence, and therefore the
 * only ones whose sender may be attributed as an activator.
 *
 * On TRON an account comes into existence in exactly these ways: a TRX transfer,
 * a TRC-10 asset transfer, an explicit account creation, a contract deployment,
 * or a TVM-level transfer of TRX/TRC-10 (which this feed cannot see at all and
 * which `resolveInternalActivator` handles instead). Nothing else creates an
 * account, and two types make that concrete: `DelegateResourceContract` and
 * `AccountPermissionUpdateContract` are both *rejected* by java-tron when the
 * target account does not exist, so neither can ever be an activation.
 *
 * Why this is a filter and not a comment: the timestamp check alone is not
 * sufficient. A mainnet account activated by an internal transfer was found
 * whose oldest visible transaction is a third party's `DelegateResourceContract`
 * landing three blocks after creation — inside any sane skew window. Attributing
 * that delegator would be a false parent presented as fact, and the fix is to
 * ask what the transaction *does* rather than only when it happened. The type
 * filter also covers the case where `create_time` is unavailable (contract
 * accounts carry none), which leaves the timestamp check with nothing to test.
 *
 * A TRC-20 transfer is deliberately absent. It only writes an entry in the token
 * contract's own storage, so it activates nothing — an address can hold a USDT
 * balance with no account record at all.
 *
 * `AccountCreateContract` is the protobuf name; `CreateAccountContract` is the
 * spelling some tooling reports, so both are accepted rather than betting on
 * which one a given response carries.
 */
/**
 * What one `wallet/getaccount` read contributes to an activation edge.
 *
 * Bundled rather than returned as two values because both come off the same
 * response and both paths through {@link TronGridClient.getActivatingTransaction}
 * need them: the creation stamp to verify the attribution, the controllers to
 * report who else can act for the account.
 */
interface IAccountActivationFacts {
    /** Creation stamp in epoch ms, or undefined when the record carries none. */
    createTime?: number;
    /** Other accounts holding owner or active permission, excluding the subject. */
    controllers: string[];
}

const ACCOUNT_CREATING_CONTRACT_TYPES = new Set([
    'AccountCreateContract',
    'CreateAccountContract',
    'TransferContract',
    'TransferAssetContract',
    'CreateSmartContract'
]);

export class TronGridClient {
    private static instance: TronGridClient | null = null;

    /**
     * TRC20 metadata already read from a contract, keyed by contract address.
     * A deployed token's decimals cannot change, so a hit never needs
     * refreshing; this keeps repeated lookups off the shared request queue.
     */
    private readonly trc20TokenInfoCache = new Map<string, ITrc20TokenInfo>();

    /** Private to enforce the singleton; rate limiting is module-level (global queue/state), not per instance. */
    private constructor() {}

    /**
   * Get the singleton instance of TronGridClient
   * This ensures all parts of the application share the same client instance
   */
    static getInstance(): TronGridClient {
        if (!TronGridClient.instance) {
            TronGridClient.instance = new TronGridClient();
        }
        return TronGridClient.instance;
    }

    /**
   * Reset the singleton instance (for testing only)
   * @internal
   */
    static resetInstance(): void {
        TronGridClient.instance = null;
    }

    /**
     * Create an independent TronWeb instance pre-configured with the platform's
     * TronGrid host and a rotating API key.
     *
     * Each call returns a fresh instance that the caller owns completely. The
     * caller may set a private key, change the address, or reconfigure the
     * instance without affecting other consumers or the shared TronGridClient.
     *
     * @param options - Optional overrides for the default platform configuration
     * @param options.privateKey - Private key to enable signing and wallet operations
     * @param options.fullHost - Override the default TronGrid endpoint
     * @returns A new, fully independent TronWeb instance
     */
    createTronWeb(options?: { privateKey?: string; fullHost?: string }): TronWeb {
        const instance = new TronWeb({
            fullHost: options?.fullHost ?? BASE_URL,
            privateKey: options?.privateKey
        });
        const apiKey = getNextApiKey();
        if (apiKey) {
            instance.setHeader({ 'TRON-PRO-API-KEY': apiKey });
        }
        return instance;
    }

    async getNowBlock(): Promise<TronGridBlock> {
        return retry(() => this.post<TronGridBlock>('/wallet/getnowblock', {}), {
            ...blockchainConfig.retry,
            onRetry: (attempt, error) => logger.warn({ attempt, error }, 'Retrying TronGrid getNowBlock')
        });
    }

    /**
     * Fetch a transaction's decoded event logs without error handling. Shared by
     * the lenient {@link getTransactionEvents} and the strict
     * {@link getTransactionEventsOrThrow} so the two differ only in how a failure is
     * surfaced, never in how the request is made.
     *
     * @param txId - Transaction hash whose event logs to read.
     * @returns The decoded events, or an empty array when the transaction has none.
     */
    private async fetchTransactionEvents(txId: string): Promise<TronGridEvent[]> {
        return enqueueRequest(async () => {
            const response = await httpClient.get<{ data: TronGridEvent[] }>(
                `${BASE_URL}/v1/transactions/${txId}/events`,
                {
                    headers: buildHeaders()
                }
            );
            return response.data?.data ?? [];
        });
    }

    /**
     * Lenient events read: returns `[]` on any failure. Suited to best-effort
     * enrichment where a missed fetch is acceptable (e.g. alert decoration) and the
     * caller cannot distinguish — nor needs to distinguish — "no events" from
     * "fetch failed".
     *
     * @param txId - Transaction hash whose event logs to read.
     * @returns The decoded events, or `[]` when the transaction has none OR the fetch failed.
     */
    async getTransactionEvents(txId: string): Promise<TronGridEvent[]> {
        try {
            return await this.fetchTransactionEvents(txId);
        } catch (error) {
            logger.error({ error, txId }, 'Failed to fetch transaction events');
            return [];
        }
    }

    /**
     * Strict events read: throws on a fetch failure instead of masking it as `[]`.
     * Required by callers that key durable state on the result — the account-history
     * token-leg sweep advances a cursor past each transaction it reads, so a
     * silently-empty result on a transient 429/network error would skip a
     * transaction's token legs permanently (they are unreconstructable without the
     * events `log_index`). Throwing lets the caller's insert-before-cursor-advance
     * discipline leave the work re-ingestable.
     *
     * @param txId - Transaction hash whose event logs to read.
     * @returns The decoded events, or `[]` only when the transaction genuinely has none.
     */
    async getTransactionEventsOrThrow(txId: string): Promise<TronGridEvent[]> {
        return this.fetchTransactionEvents(txId);
    }

    /**
     * Fetch one block, with every transaction in it, via `/wallet/getblockbynum`.
     *
     * Block sync's main input. The response is parsed with exact integers,
     * because contract amounts such as a TRC-10 transfer's `amount` can pass
     * 2^53, and a plain parse would round them before sync or the ClickHouse
     * chain-data copy sees them. Such a field arrives as a decimal string.
     *
     * Two kinds of failure are retried, each on its own schedule. A transport
     * failure (a network error, a 5xx, a 429) is retried up to six times by
     * the inner loop. A successful reply with no block, which is what a node
     * sends for a block it has not served yet, is retried up to three times by
     * the outer loop, see {@link BLOCK_NOT_YET_AVAILABLE_RETRY}. Before the
     * outer loop existed, that empty reply passed straight through as a
     * success and sync failed the block on its missing timestamp without
     * trying again.
     *
     * @param blockNumber - The height to fetch.
     * @returns The block exactly as java-tron renders it, always with a header
     *          timestamp.
     * @throws {BlockNotYetAvailableError} When TronGrid still sends no block
     *         after the not-yet-served retries, so the caller can fail the
     *         block into the backfill queue.
     */
    async getBlockByNumber(blockNumber: number): Promise<TronGridBlock> {
        return retry(() => this.fetchServedBlock(blockNumber), {
            ...BLOCK_NOT_YET_AVAILABLE_RETRY,
            shouldRetry: (error) => error instanceof BlockNotYetAvailableError,
            onRetry: (attempt, _error, delayMs) => logger.warn(
                { attempt, blockNumber, delayMs },
                'TronGrid has not served block yet; retrying getBlockByNumber'
            )
        });
    }

    /**
     * Fetch one block and reject a reply that carries no block.
     *
     * Kept apart from {@link getBlockByNumber} so the transport retry and the
     * not-yet-served retry stay two separate loops with separate budgets. The
     * inner retry only fires on errors, and an empty reply is not one, so this
     * method turns it into a {@link BlockNotYetAvailableError} for the outer
     * loop to act on.
     *
     * @param blockNumber - The height to fetch, also carried on the error so
     *                      the log line names it.
     * @returns The block, confirmed to have a header timestamp.
     * @throws {BlockNotYetAvailableError} When the reply has no header
     *         timestamp.
     */
    private async fetchServedBlock(blockNumber: number): Promise<TronGridBlock> {
        const block = await retry(() => this.post<TronGridBlock>('/wallet/getblockbynum', { num: blockNumber }, { exactIntegers: true }), {
            retries: 6,
            delayMs: 1000,
            factor: 2,
            onRetry: (attempt, error) => logger.warn({ attempt, error, blockNumber }, 'Retrying TronGrid getBlockByNumber')
        });
        const timestamp = block?.block_header?.raw_data?.timestamp;
        if (timestamp === undefined || timestamp === null) {
            throw new BlockNotYetAvailableError(blockNumber);
        }
        return block;
    }

    /**
     * Fetch a single raw transaction by id via `/wallet/gettransactionbyid`.
     *
     * Returns the transaction's `raw_data` (contract, memo, type) and `ret`
     * (contractRet status). This is the complement to `getTransactionInfo`,
     * which carries the receipt, fee, and block number but not `raw_data`.
     *
     * Returns null only when the node answers that it has no transaction with
     * that id. A transport failure throws once the retries are spent, so a
     * caller can tell a failed request from a missing transaction; reporting a
     * TronGrid outage as "no such transaction" would be a wrong answer.
     *
     * The reply is parsed with exact integers, because a TRC-10 amount in the
     * parameter can exceed 2^53, and the transaction detail cache stores the
     * reply as it is.
     *
     * @param txId - Transaction hash to fetch.
     * @returns The raw transaction, or null when the node has none with that id.
     */
    async getTransactionById(txId: string): Promise<TronGridTransaction | null> {
        const tx = await retry(
            () => this.post<TronGridTransaction>('/wallet/gettransactionbyid', { value: txId }, { exactIntegers: true }),
            {
                ...blockchainConfig.retry,
                onRetry: (attempt, error) => logger.warn({ attempt, error, txId }, 'Retrying TronGrid getTransactionById')
            }
        );
        // An unknown id returns an empty object `{}` (no txID), not an error.
        return tx?.txID ? tx : null;
    }

    /**
     * Fetch every transaction receipt in one block via
     * `/wallet/gettransactioninfobyblocknum`.
     *
     * Block sync needs receipts to populate the energy, bandwidth, and internal
     * transaction fields, which the block payload itself does not carry. Asking
     * for them one transaction at a time through {@link getTransactionInfo} would
     * mean several hundred requests for a busy block, and at the client's 200ms
     * request gap that is tens of seconds per block. This endpoint answers for
     * the whole block at once, so the cost stays at one extra call — one extra
     * throttle slot — however many transactions the block holds.
     *
     * Two kinds of failure are retried on separate budgets, the way
     * {@link getBlockByNumber} retries them. A transport failure (a network
     * error, a 5xx, a 429) is retried by the inner loop on the block-sync retry
     * budget. A successful reply holding fewer receipts than the block has
     * transactions, which is what a node sends for a block it does not hold
     * yet, is retried by the outer loop, see
     * {@link RECEIPTS_NOT_YET_AVAILABLE_RETRY}. That reply must not pass as
     * "this block has no receipts": accepted as it is, the block is stored
     * without its energy, fee, log, and internal transaction data.
     *
     * Nothing is thrown, because the caller treats receipts as enrichment: a
     * block that loses them is still a complete, correctly indexed block, and
     * failing the whole block over an optional enrichment call would push it
     * into the backfill queue over a problem it can survive. When the attempts
     * end without a complete answer, whether on a reply still short after its
     * retries or on a transport failure that outlasts its own, the fullest short
     * answer any attempt returned is handed back. That is an empty array when no
     * attempt served a receipt. The caller compares what it gets with the
     * block's transactions to decide whether the receipts are complete.
     *
     * @param blockNumber - Height whose receipts are wanted. The caller already
     *                      holds the block itself and needs only the execution
     *                      results the block payload omits.
     * @param transactionCount - How many transactions that block holds. It is
     *                           what tells a complete answer from one a node sent
     *                           before it held the block, so a short answer is
     *                           retried instead of accepted. An empty block
     *                           passes 0 and any answer is complete.
     * @returns One entry per transaction, each carrying the `id` a caller joins
     *          back to the block's transactions on. Fewer than
     *          `transactionCount` when TronGrid never served them all, and empty
     *          when the block has no transactions or no attempt served a
     *          receipt. Parsed
     *          with exact integers, like {@link getBlockByNumber}, so an amount
     *          beyond 2^53 arrives as a decimal string rather than a rounded
     *          number.
     */
    async getTransactionInfoByBlockNum(blockNumber: number, transactionCount: number): Promise<TronGridTransactionInfo[]> {
        let infos: TronGridTransactionInfo[] = [];
        // The fullest short answer any attempt returned, kept because the
        // retries end on the last attempt's outcome and that one can be emptier
        // than an earlier one, or a transport failure carrying nothing.
        let best: TronGridTransactionInfo[] = [];

        try {
            infos = await retry(() => this.fetchServedReceipts(blockNumber, transactionCount), {
                ...RECEIPTS_NOT_YET_AVAILABLE_RETRY,
                shouldRetry: (error) => error instanceof BlockReceiptsNotYetAvailableError,
                onRetry: (attempt, error, delayMs) => {
                    best = selectBetterReceipts(best, error);
                    logger.warn(
                        { attempt, delayMs, ...describeReceiptShortfall(error, blockNumber) },
                        'TronGrid has not served every receipt for block yet; retrying getTransactionInfoByBlockNum'
                    );
                }
            });
        } catch (error) {
            // Keep what did arrive, from whichever attempt served most of it.
            // The block is still committed, and the caller marks its receipts
            // incomplete from the count. `receiptCount` names the list actually
            // returned, which the final error does not when an earlier attempt
            // served more.
            infos = selectBetterReceipts(best, error);
            if (error instanceof BlockReceiptsNotYetAvailableError) {
                logger.warn(
                    { ...describeReceiptShortfall(error, blockNumber), receiptCount: countJoinableReceipts(infos) },
                    'TronGrid still returned fewer receipts than the block has transactions after every retry'
                );
            } else {
                logger.error(
                    { error, blockNumber, receiptCount: countJoinableReceipts(infos) },
                    'Failed to fetch block transaction receipts'
                );
            }
        }

        return infos;
    }

    /**
     * Fetch one block's receipts and reject a reply that does not cover every
     * transaction.
     *
     * Kept apart from {@link getTransactionInfoByBlockNum} so the transport
     * retry and the not-yet-served retry stay two separate loops with separate
     * budgets, as {@link fetchServedBlock} does for the block. The inner retry
     * only fires on errors, and a short reply is not one, so this method turns
     * it into a {@link BlockReceiptsNotYetAvailableError} for the outer loop to
     * act on.
     *
     * @param blockNumber - The height whose receipts to fetch, also carried on
     *                      the error so the log line names it.
     * @param transactionCount - How many receipts a complete answer holds.
     * @returns The receipts, confirmed to cover every transaction in the block.
     * @throws {BlockReceiptsNotYetAvailableError} When the reply covers fewer
     *         transactions than the block holds.
     */
    private async fetchServedReceipts(blockNumber: number, transactionCount: number): Promise<TronGridTransactionInfo[]> {
        const response = await retry(
            () => this.post<unknown>('/wallet/gettransactioninfobyblocknum', { num: blockNumber }, { exactIntegers: true }),
            {
                ...blockchainConfig.retry,
                onRetry: (attempt, error) =>
                    logger.warn({ attempt, error, blockNumber }, 'Retrying TronGrid getTransactionInfoByBlockNum')
            }
        );
        // A block holding no transactions answers with an empty object rather
        // than an empty array, so the shape check is what stops a non-array
        // reaching a caller that is about to map over it.
        const infos: TronGridTransactionInfo[] = Array.isArray(response) ? response : [];
        if (countJoinableReceipts(infos) < transactionCount) {
            throw new BlockReceiptsNotYetAvailableError(blockNumber, transactionCount, infos, readUpstreamError(response));
        }
        return infos;
    }

    /**
     * Fetch a single transaction's receipt by id via `/wallet/gettransactioninfobyid`.
     *
     * The receipt is written when a block runs the transaction, so it carries
     * what the signed transaction cannot: the block number and time, the fee,
     * and the energy and bandwidth used. It does not carry `raw_data`, which is
     * why `getTransactionById` is the complement.
     *
     * A node answers HTTP 200 with an empty object `{}` both for an unknown id
     * and for a receipt it has not served yet. The second case happens for a
     * transaction a few seconds old, because TronGrid spreads requests across
     * nodes that can be a few seconds apart. That reply has no `id` and is
     * returned as null, because every field a caller reads from a receipt
     * would be missing from it. A transport failure throws once the retries
     * are spent, so a caller can tell a failed request from a missing receipt.
     * The reply is parsed with exact integers, because exchange and internal
     * transaction amounts can exceed 2^53.
     *
     * @param txId - Transaction hash whose receipt to fetch.
     * @returns The receipt, or null when the node has no receipt for that id.
     */
    async getTransactionInfo(txId: string): Promise<TronGridTransactionInfo | null> {
        const info = await retry(
            () => this.post<TronGridTransactionInfo>('/wallet/gettransactioninfobyid', { value: txId }, { exactIntegers: true }),
            {
                ...blockchainConfig.retry,
                onRetry: (attempt, error) => logger.warn({ attempt, error, txId }, 'Retrying TronGrid getTransactionInfo')
            }
        );
        return info?.id ? info : null;
    }

    async getAccountResource(address: string, visible = true): Promise<TronGridAccountResourceResponse> {
        return retry(
            () => this.post<TronGridAccountResourceResponse>('/wallet/getaccountresource', { address, visible }),
            {
                ...blockchainConfig.retry,
                onRetry: (attempt, error) =>
                    logger.warn({ attempt, error, address }, 'Retrying TronGrid getAccountResource')
            }
        );
    }

    async getEnergyPrices(): Promise<TronGridEnergyPricePoint[]> {
        try {
            return await enqueueRequest(async () => {
                const response = await httpClient.get<{ prices: string | null }>(`${BASE_URL}/wallet/getenergyprices`, {
                    headers: buildHeaders()
                });

                const raw = response.data?.prices;
                if (!raw) {
                    return [];
                }

                return raw
                    .split(',')
                    .map(point => point.trim())
                    .filter(Boolean)
                    .map(point => {
                        const [time, price] = point.split(':');
                        const numericPrice = Number(price);
                        return {
                            time,
                            price: Number.isFinite(numericPrice) ? numericPrice : NaN
                        };
                    })
                    .filter(item => Number.isFinite(item.price));
            });
        } catch (error) {
            logger.error({ error }, 'Failed to fetch energy prices');
            return [];
        }
    }

    async getDelegatedResourceAccountIndex(address: string, visible = true): Promise<string[]> {
        try {
            const response = await this.post<TronGridDelegatedAccountIndexResponse>(
                '/wallet/getdelegatedresourceaccountindexv2',
                {
                    value: address,
                    visible
                }
            );

            const accounts = response?.toAccounts;
            if (!accounts || !Array.isArray(accounts)) {
                return [];
            }

            return accounts
                .map(item => {
                    if (typeof item === 'string') {
                        return item;
                    }
                    if (item && typeof item.toAddress === 'string') {
                        return item.toAddress;
                    }
                    return null;
                })
                .filter((value): value is string => Boolean(value));
        } catch (error) {
            logger.error({ error, address }, 'Failed to fetch delegated resource account index');
            return [];
        }
    }

    async getDelegatedResource(
        fromAddress: string,
        toAddress: string,
        visible = true
    ): Promise<TronGridDelegatedResourceResponse | null> {
        try {
            return await this.post<TronGridDelegatedResourceResponse>('/wallet/getdelegatedresourcev2', {
                fromAddress,
                toAddress,
                visible
            });
        } catch (error) {
            logger.error({ error, fromAddress, toAddress }, 'Failed to fetch delegated resource');
            return null;
        }
    }

    /**
     * Get account information including permissions.
     * Used by plugins to discover pool memberships via active_permission keys.
     */
    async getAccount(address: string, visible = true): Promise<TronGridAccountResponse | null> {
        try {
            return await retry(
                () => this.post<TronGridAccountResponse>('/wallet/getaccount', { address, visible }),
                {
                    ...blockchainConfig.retry,
                    onRetry: (attempt, error) =>
                        logger.warn({ attempt, error, address }, 'Retrying TronGrid getAccount')
                }
            );
        } catch (error) {
            logger.error({ error, address }, 'Failed to fetch account');
            return null;
        }
    }

    /**
     * Probe an account's unclaimed (withdrawable) staking/vote rewards via
     * `/wallet/getReward`. The reward is real net worth the ledger cannot see —
     * it enters the balance only when a `WithdrawBalanceContract` claims it — so
     * the balance-snapshot sampler reads it here. Returns 0 on a miss or a
     * transport failure (logged) rather than throwing: a snapshot without the
     * reward figure is still worth capturing, and callers treat 0 as "none known".
     *
     * @param address - Base58 account address to probe.
     * @param visible - True to send/receive base58 addresses (TronGrid's `visible` flag).
     * @returns The withdrawable reward in sun, or 0 when none/unavailable.
     */
    async getReward(address: string, visible = true): Promise<number> {
        try {
            const response = await retry(
                () => this.post<{ reward?: number }>('/wallet/getReward', { address, visible }),
                {
                    ...blockchainConfig.retry,
                    onRetry: (attempt, error) =>
                        logger.warn({ attempt, error, address }, 'Retrying TronGrid getReward')
                }
            );
            const reward = Number(response?.reward ?? 0);
            return Number.isFinite(reward) && reward > 0 ? reward : 0;
        } catch (error) {
            logger.error({ error, address }, 'Failed to fetch withdrawable reward');
            return 0;
        }
    }

    /**
     * List every Super Representative candidate with its vote count.
     *
     * The staking rewards calculator divides each block's rewards by these
     * vote counts. The call goes through the shared queue and retries like
     * block sync, so a passing 429 does not fail a scheduled refresh.
     *
     * @returns Every candidate, unsorted, with hex addresses.
     * @throws Error when every attempt fails.
     */
    async listWitnesses(): Promise<TronGridWitness[]> {
        const response = await retry(() => this.post<{ witnesses?: TronGridWitness[] }>('/wallet/listwitnesses', {}), {
            ...blockchainConfig.retry,
            onRetry: (attempt, error) => logger.warn({ attempt, error }, 'Retrying TronGrid listWitnesses')
        });
        return response?.witnesses ?? [];
    }

    /**
     * Read the share of rewards one Super Representative keeps.
     *
     * TRON calls this the brokerage. Voters receive the rest, so the staking
     * rewards calculator needs it for every representative it lists. TronGrid
     * answers 0 both for a representative that keeps nothing and for an
     * address that is not a representative, so callers ask only about listed
     * representatives.
     *
     * java-tron's brokerage handler writes `{"Error": ...}` into the body with
     * HTTP 200 instead of an error status, so an answer carrying no `brokerage`
     * is a failed lookup rather than a zero commission. A genuine 0% arrives as
     * an explicit `{"brokerage": 0}`, because that handler writes the number
     * into the JSON by hand rather than letting protobuf omit a default value.
     * Rejecting the absent field stops a failed lookup from being stored as a
     * 0% commission, which would rank that representative at the top of the
     * calculator until the next refresh.
     *
     * @param address - The representative's address, hex or Base58.
     * @returns The percentage kept, from 0 to 100.
     * @throws Error when every attempt fails, the answer carries no brokerage,
     *   or the answer is not a percentage.
     */
    async getBrokerage(address: string): Promise<number> {
        const response = await retry(
            () => this.post<{ brokerage?: number | null; Error?: string }>('/wallet/getBrokerage', { address }),
            {
                ...blockchainConfig.retry,
                onRetry: (attempt, error) => logger.warn({ attempt, error, address }, 'Retrying TronGrid getBrokerage')
            }
        );
        if (response?.brokerage === undefined || response.brokerage === null) {
            throw new Error(`TronGrid returned no brokerage for ${address}: ${response?.Error ?? JSON.stringify(response)}`);
        }
        const brokerage = Number(response.brokerage);
        if (!Number.isFinite(brokerage) || brokerage < 0 || brokerage > 100) {
            throw new Error(`TronGrid returned an invalid brokerage for ${address}: ${String(response.brokerage)}`);
        }
        return brokerage;
    }

    /**
     * Call a read-only contract method and return its raw answer.
     *
     * Uses `/wallet/triggerconstantcontract`, which executes the call without
     * a transaction, so it costs no energy and needs no key for the owner;
     * see {@link ZERO_ADDRESS}. Returns null on a failed call, a reverted
     * call, or a transport failure (logged), so a caller branches on presence
     * rather than catching.
     *
     * @param contractAddress - Base58 address of the contract to call.
     * @param functionSelector - Solidity signature such as `decimals()`.
     * @returns The ABI-encoded return data as hex, or null when unavailable.
     */
    async callConstantContract(contractAddress: string, functionSelector: string): Promise<string | null> {
        let answer: string | null = null;
        try {
            const response = await retry(
                () => this.post<{ constant_result?: string[]; result?: { result?: boolean } }>(
                    '/wallet/triggerconstantcontract',
                    {
                        owner_address: ZERO_ADDRESS,
                        contract_address: contractAddress,
                        function_selector: functionSelector,
                        visible: true
                    }
                ),
                {
                    ...blockchainConfig.retry,
                    onRetry: (attempt, error) =>
                        logger.warn({ attempt, error, contractAddress, functionSelector }, 'Retrying TronGrid triggerconstantcontract')
                }
            );
            const result = response?.constant_result?.[0];
            answer = response?.result?.result !== false && typeof result === 'string' && result.length > 0 ? result : null;
        } catch (error) {
            logger.error({ error, contractAddress, functionSelector }, 'Failed to call constant contract method');
        }
        return answer;
    }

    /**
     * Read a TRC20 token's symbol, name, and decimals from its contract. See
     * {@link ITronGridService.getTrc20TokenInfo}.
     *
     * `decimals()` decides whether the address is a token at all: without it
     * no amount can be converted, so the lookup answers null and nothing is
     * cached, letting a later call retry. `symbol()` and `name()` are optional
     * metadata and a missing answer is recorded as null.
     *
     * @param contractAddress - Base58 address of the token contract.
     * @returns The token's details, or null when it is not a readable TRC20 token.
     */
    async getTrc20TokenInfo(contractAddress: string): Promise<ITrc20TokenInfo | null> {
        let info = this.trc20TokenInfoCache.get(contractAddress) ?? null;

        if (!info) {
            const decimals = decodeAbiDecimals(await this.callConstantContract(contractAddress, 'decimals()'));
            if (decimals !== null) {
                const symbol = decodeAbiString(await this.callConstantContract(contractAddress, 'symbol()'));
                const name = decodeAbiString(await this.callConstantContract(contractAddress, 'name()'));
                info = { contractAddress, symbol, name, decimals };
                this.trc20TokenInfoCache.set(contractAddress, info);
            }
        }

        return info;
    }

    /**
     * Resolve a TRC10 token to its source-agnostic record by chain-assigned id.
     *
     * Queries `/wallet/getassetissuebyid` and maps the raw asset to {@link ITrc10}.
     * The hex form is requested deliberately so decoding is deterministic; the
     * caller never sees the wire shape. Returns null on a malformed id, a miss,
     * or a transport failure (logged) so callers branch on presence, not throws.
     *
     * @param tokenId - Chain-assigned numeric asset id, as a string.
     * @returns The resolved token, or null when none carries that id.
     */
    async getTrc10(tokenId: string): Promise<ITrc10 | null> {
        if (!tokenId || !/^\d+$/.test(String(tokenId))) {
            return null;
        }
        try {
            const raw = await retry(
                () => this.post<TronGridAssetIssue>('/wallet/getassetissuebyid', { value: String(tokenId) }),
                {
                    ...blockchainConfig.retry,
                    onRetry: (attempt, error) =>
                        logger.warn({ attempt, error, tokenId }, 'Retrying TronGrid getAssetIssueById')
                }
            );
            return TronGridClient.mapAssetIssueToTrc10(raw);
        } catch (error) {
            logger.error({ error, tokenId }, 'Failed to fetch TRC10 token by id');
            return null;
        }
    }

    /**
     * Resolve the single TRC10 token issued by an account, by owner address.
     *
     * TRON permits exactly one asset issuance per account, so the owner resolves
     * the token deterministically even when its id is not yet known — the case a
     * creation observer faces, and the basis for the "already issued?" pre-flight
     * check. Queries `/wallet/getassetissuebyaccount` (owner sent as hex for
     * deterministic decoding) and returns the first asset mapped to {@link ITrc10}.
     *
     * @param ownerAddress - Base58 issuer address.
     * @returns The account's token, or null when it has issued none.
     */
    async getTrc10ByOwner(ownerAddress: string): Promise<ITrc10 | null> {
        if (!ownerAddress) {
            return null;
        }
        let ownerHex: string;
        try {
            ownerHex = ownerAddress.startsWith('T') ? tronWeb.address.toHex(ownerAddress) : ownerAddress;
        } catch (error) {
            logger.warn({ error, ownerAddress }, 'Failed to convert owner address to hex');
            return null;
        }
        try {
            const response = await retry(
                () => this.post<{ assetIssue?: TronGridAssetIssue[] }>('/wallet/getassetissuebyaccount', { address: ownerHex }),
                {
                    ...blockchainConfig.retry,
                    onRetry: (attempt, error) =>
                        logger.warn({ attempt, error, ownerAddress }, 'Retrying TronGrid getAssetIssueByAccount')
                }
            );
            const first = response?.assetIssue?.[0];
            return first ? TronGridClient.mapAssetIssueToTrc10(first) : null;
        } catch (error) {
            logger.error({ error, ownerAddress }, 'Failed to fetch TRC10 token by owner');
            return null;
        }
    }

    /**
     * Map a raw TronGrid asset-issue record to the normalized {@link ITrc10}.
     *
     * Centralizes every decode (hex text → UTF-8, hex owner → Base58, SUN/epoch
     * normalization) so the wire shape stays contained in this client. Returns
     * null when the record lacks a token id, since an id-less record cannot be
     * linked or looked up and is not worth surfacing.
     *
     * @param raw - The asset object straight from TronGrid.
     * @returns A normalized token record, or null when it has no id.
     */
    private static mapAssetIssueToTrc10(raw: TronGridAssetIssue | null | undefined): ITrc10 | null {
        if (!raw || raw.id === undefined || raw.id === null || String(raw.id).length === 0) {
            return null;
        }
        return {
            tokenId: String(raw.id),
            ownerAddress: TronGridClient.toBase58Address(raw.owner_address) ?? '',
            name: TronGridClient.hexToUtf8(raw.name),
            abbreviation: TronGridClient.hexToUtf8(raw.abbr),
            description: TronGridClient.hexToUtf8(raw.description),
            url: TronGridClient.hexToUtf8(raw.url),
            totalSupply: Number(raw.total_supply ?? 0),
            precision: Number(raw.precision ?? 0),
            icoNumTokens: Number(raw.num ?? 0),
            icoTrxNum: Number(raw.trx_num ?? 0),
            saleStart: Number(raw.start_time ?? 0),
            saleEnd: Number(raw.end_time ?? 0),
            frozenSupply: Array.isArray(raw.frozen_supply)
                ? raw.frozen_supply.map(entry => ({
                    frozenAmount: Number(entry.frozen_amount ?? 0),
                    frozenDays: Number(entry.frozen_days ?? 0)
                }))
                : [],
            freeAssetNetLimit: Number(raw.free_asset_net_limit ?? 0),
            publicFreeAssetNetLimit: Number(raw.public_free_asset_net_limit ?? 0),
            voteScore: Number(raw.vote_score ?? 0)
        };
    }

    /**
     * Decode a TronGrid hex-encoded text field to UTF-8.
     *
     * Asset name/abbr/description/url come back hex-encoded when queried without
     * `visible`. The guard tolerates an already-decoded value (returned as-is)
     * so a provider quirk can't crash the mapper.
     *
     * @param hex - Hex string from TronGrid, or undefined.
     * @returns The decoded text, or '' when absent or undecodable.
     */
    private static hexToUtf8(hex?: string): string {
        if (!hex) {
            return '';
        }
        try {
            if (/^[0-9a-fA-F]*$/.test(hex) && hex.length % 2 === 0) {
                return Buffer.from(hex, 'hex').toString('utf8');
            }
            return hex;
        } catch {
            return '';
        }
    }

    /**
     * Fetch paginated TRC20 transactions for an account via the v1 REST API.
     *
     * @param base58Address - Account address in base58 format
     * @param params - Query parameters (only_confirmed, limit, fingerprint, etc.)
     * @returns Raw response data with transactions and pagination metadata
     */
    async getTrc20Transactions<T>(base58Address: string, params: Record<string, string | number | boolean>): Promise<T> {
        return enqueueRequest(async () => {
            const response = await httpClient.get<T>(
                `${BASE_URL}/v1/accounts/${base58Address}/transactions/trc20`,
                { params, headers: buildHeaders(), timeout: 15000 }
            );
            return response.data;
        });
    }

    /**
     * Fetch a contract's emitted events via the v1 REST API, filtered
     * server-side by `event_name` so rare events on a high-volume contract
     * cost one request per poll instead of a client-side sift through the
     * firehose. The address-tags module polls the USDT contract's
     * `AddedBlackList`/`RemovedBlackList` this way — the alternative, a
     * `TriggerSmartContract` observer, would receive every USDT transfer on
     * TRON and shed exactly the rare events that matter when its bounded
     * queue overflows.
     *
     * Routed through the same `enqueueRequest` throttle and rotating-key
     * headers as every other call, so scheduled polls share the global
     * TronGrid budget with live block sync.
     *
     * @param contractAddress - Base58 contract address whose events to read.
     * @param params - Query parameters (`event_name`, `min_block_timestamp`,
     *                 `order_by`, `limit`, `fingerprint`).
     * @returns Raw response data with events and pagination metadata
     *          (`meta.fingerprint`).
     */
    async getContractEvents<T>(contractAddress: string, params: Record<string, string | number | boolean>): Promise<T> {
        return enqueueRequest(async () => {
            const response = await httpClient.get<T>(
                `${BASE_URL}/v1/contracts/${contractAddress}/events`,
                { params, headers: buildHeaders(), timeout: 15000 }
            );
            return response.data;
        });
    }

    /**
     * Fetch paginated native/contract transactions for an account via the v1 REST API.
     *
     * Covers every non-TRC20 transaction type — native TRX transfers, TRC10,
     * staking/delegation, and raw contract calls — that the account participated
     * in. Pair this with `getTrc20Transactions` to assemble an account's complete
     * history; the account-history module walks both, fingerprint-paged.
     *
     * Routed through the same `enqueueRequest` throttle and rotating-key headers
     * as every other call, so a long account backfill shares the global TronGrid
     * rate budget rather than competing with live block sync.
     *
     * @param base58Address - Account address in base58 format.
     * @param params - Query parameters (`only_confirmed`, `limit`, `fingerprint`, optional `min_timestamp`/`max_timestamp`).
     * @returns Raw response data with transactions and pagination metadata (`meta.fingerprint`).
     */
    async getAccountTransactions<T>(base58Address: string, params: Record<string, string | number | boolean>): Promise<T> {
        return enqueueRequest(async () => {
            const response = await httpClient.get<T>(
                `${BASE_URL}/v1/accounts/${base58Address}/transactions`,
                { params, headers: buildHeaders(), timeout: 15000 }
            );
            return response.data;
        });
    }

    /**
     * Fetch paginated internal (TVM) transactions for an account via the v1 REST
     * API. Internal transfers are TRX/TRC10 moves a contract performs during
     * execution; they are not top-level transactions, so neither
     * `getAccountTransactions` nor `getTrc20Transactions` surfaces them — a contract
     * paying TRX to the account is invisible without this endpoint. Each item
     * carries the protocol internal-transaction hash (`internal_tx_id`, identical to
     * the node's `TransactionInfo` hash) and an inline `call_value` asset map, so
     * value attribution needs no per-transaction detail call.
     *
     * Routed through the same `enqueueRequest` throttle and rotating-key headers as
     * every other call, so it shares the global TronGrid budget with live block sync.
     *
     * @param base58Address - Account address in base58 format.
     * @param params - Query parameters (`only_confirmed`, `limit`, `fingerprint`, `order_by`).
     * @returns Raw response data with internal transactions and pagination metadata (`meta.fingerprint`).
     */
    async getAccountInternalTransactions<T>(base58Address: string, params: Record<string, string | number | boolean>): Promise<T> {
        return enqueueRequest(async () => {
            const response = await httpClient.get<T>(
                `${BASE_URL}/v1/accounts/${base58Address}/internal-transactions`,
                { params, headers: buildHeaders(), timeout: 15000 }
            );
            return response.data;
        });
    }

    /**
     * Send one read request to a java-tron HTTP endpoint, for the blockchain
     * node service.
     *
     * The service reads many endpoints and returns everything each replies,
     * so it names the endpoint rather than this client growing a method per
     * endpoint. The request shares the queue, keys, and retries of every other
     * call. The reply is parsed with exact integers, because an amount in it
     * can exceed 2^53, and a failure is thrown rather than returned as null,
     * so an outage never reads as "nothing there".
     *
     * @param path - The endpoint, such as `/wallet/getaccount`.
     * @param payload - The request body.
     * @returns The reply as the node sent it.
     * @throws The request's error once the retries are spent.
     */
    async nodePost<T>(path: string, payload: Record<string, unknown>): Promise<T> {
        return retry(
            () => this.post<T>(path, payload, { exactIntegers: true }),
            {
                ...blockchainConfig.retry,
                onRetry: (attempt, error) => logger.warn({ attempt, error, path }, 'Retrying TronGrid node read')
            }
        );
    }

    /**
     * Send one read request to TronGrid's indexed `/v1` API, for the
     * blockchain node service.
     *
     * The `/v1` endpoints list an account's history and a contract's events,
     * which a node alone does not index. Same queue, keys, retries, and exact
     * integer parsing as {@link nodePost}. A 4xx reply is the index's final
     * answer about the request, such as a bad cursor, so it is not retried.
     *
     * @param path - The endpoint, such as `/v1/accounts/<address>/transactions`.
     * @param params - The query string parameters.
     * @returns The reply as the index sent it.
     * @throws The request's error once the retries are spent.
     */
    async indexGet<T>(path: string, params: Record<string, string | number | boolean>): Promise<T> {
        return retry(
            () => enqueueRequest(async () => {
                const response = await httpClient.get<T>(`${BASE_URL}${path}`, {
                    params,
                    headers: buildHeaders(),
                    timeout: 15000,
                    ...EXACT_INTEGER_RESPONSE
                });
                return response.data;
            }),
            {
                ...blockchainConfig.retry,
                onRetry: (attempt, error) => logger.warn({ attempt, error, path }, 'Retrying TronGrid index read')
            }
        );
    }

    /**
     * Resolve the account that activated `base58Address`, guarding against the
     * top-level feed's blind spot for internally-activated accounts.
     *
     * Why: every TRON address only exists after a funded account pays (~1 TRX) to
     * create it, so the account's activating transaction is its oldest and that
     * transaction's `owner_address` is the activator. Ancestor-climb tooling walks
     * this edge repeatedly to trace an address back toward its origin, so resolving
     * it from just the single oldest transaction (ascending, `limit=1`) keeps the
     * common path to one request rather than a full history walk.
     *
     * The trap: the account-transactions feed surfaces only top-level transactions,
     * NOT the internal (contract) transfer that activates an account created by a
     * contract. For such an account the oldest VISIBLE transaction is a later,
     * unrelated transfer, and its `owner_address` is that later sender — not the
     * activator. The `owner !== self` check alone cannot tell this false edge apart
     * from a genuine funder→account transfer, because both have a third-party owner.
     *
     * How: after finding a candidate edge, put it through
     * {@link isPlausibleActivation}, which asks both what the transaction does
     * and when it happened — the account's authoritative `create_time` comes from
     * {@link getAccount} for the second half of that test. A candidate that fails
     * either half is not the activation, which means the real one happened
     * through an internal transfer this feed cannot see, so the method falls back
     * to {@link resolveInternalActivator}: it reads the same activation off the
     * internal-transactions endpoint and returns the contract that paid for it.
     * Only when that fallback also finds nothing is the activator truly
     * unresolvable and null returned.
     *
     * Cost: two throttled requests on the common path, three when the internal
     * fallback runs — which includes accounts with no top-level transactions at
     * all, because those still need the account record and the internal feed
     * before they can be called unresolvable. Every call shares the rotating-key
     * headers and the global TronGrid rate budget, so a caller climbing a chain
     * must stay sequential and bound its depth.
     *
     * @param base58Address - Account whose activator to resolve, base58 format.
     * @returns The activating edge — from the top-level feed, or from the internal
     *   feed when the account was activated by a contract — or null when neither
     *   feed yields a usable edge (no transactions at all, or an activation whose
     *   sender cannot be attributed).
     * @throws When the account record cannot be read, because the guard below
     *   cannot distinguish a genuine activation from a false one without it and
     *   an unverified edge must never be published as fact.
     */
    async getActivatingTransaction(base58Address: string): Promise<IActivatingTransaction | null> {
        const response = await this.getAccountTransactions<IAccountTransactionsResponse>(base58Address, {
            only_confirmed: true,
            limit: 1,
            order_by: 'block_timestamp,asc'
        });
        let result: IActivatingTransaction | null = null;
        // Read once and reused by both paths below: the account record carries the
        // creation stamp the guard needs and the permission keys the subject is
        // controlled by, and neither path should pay for a second lookup.
        let facts: IAccountActivationFacts | null = null;
        const oldest = response.data?.[0];
        const contract = oldest?.raw_data?.contract?.[0];
        const activatorAddress = TronGridClient.toBase58Address(contract?.parameter?.value?.owner_address);
        if (oldest && activatorAddress && activatorAddress !== base58Address) {
            // Confirm the candidate is genuinely the activation and not a later
            // transfer that merely happens to be the oldest VISIBLE one. The account
            // was activated at its authoritative create_time; if that predates the
            // oldest visible transaction, the real (internal) activation is invisible
            // to this feed and attributing this transfer's sender would be a false
            // edge, so leave result null.
            facts = await this.fetchAccountActivationFacts(base58Address);
            if (TronGridClient.isPlausibleActivation(oldest.block_timestamp, facts.createTime, contract?.type)) {
                result = {
                    subjectAddress: base58Address,
                    activatorAddress,
                    txId: oldest.txID,
                    blockTimestamp: oldest.block_timestamp,
                    contractType: contract?.type ?? 'unknown',
                    subjectControllers: facts.controllers,
                    creationTimeVerified: typeof facts.createTime === 'number'
                };
            }
        }
        if (!result) {
            // Every path that lands here means the top-level feed could not name an
            // activator: no transactions at all, an oldest transaction the account
            // sent itself, or a candidate the create_time guard rejected as a false
            // edge. All three are the signature of a contract-created account, whose
            // activating value move is an internal transfer. Resolving it costs one
            // more request and is paid only on this uncommon path.
            if (!facts) {
                facts = await this.fetchAccountActivationFacts(base58Address);
            }
            result = await this.resolveInternalActivator(base58Address, facts);
        }
        return result;
    }

    /**
     * Read everything the account record contributes to an activation edge in one
     * request: the creation stamp the guard checks against, and the other accounts
     * holding permission over this one.
     *
     * Why the two come together: both live on the same `wallet/getaccount`
     * response, the guard already requires that call, and a separate lookup for
     * the permission keys would double the cost of the common path for
     * information already in hand.
     *
     * Why a failed lookup throws: the guard treats an unknown `create_time` as
     * having nothing to disprove a candidate edge with. `getAccount` answers null
     * on a transport failure, so folding that into the same undefined value let
     * one failed request turn into a confidently-wrong parent presented to the
     * user as fact. The ancestry climb reports the throw as `provider-error` and
     * the tool offers a retry.
     *
     * @param base58Address - Account to read.
     * @returns Its creation stamp (undefined when the record carries none, as
     *   contract and genesis-era accounts do) and its other controllers.
     * @throws When the account lookup itself failed, so a provider outage is
     *   never mistaken for an account without a creation stamp.
     */
    private async fetchAccountActivationFacts(base58Address: string): Promise<IAccountActivationFacts> {
        const account = await this.getAccount(base58Address);
        if (!account) {
            throw new Error(`TronGrid account lookup failed for ${base58Address}; cannot verify its activating transaction.`);
        }
        return {
            createTime: typeof account.create_time === 'number' ? account.create_time : undefined,
            controllers: TronGridClient.resolveAccountControllers(base58Address, account)
        };
    }

    /**
     * List the other accounts that can authorise this account's transactions.
     *
     * Why an ancestry consumer wants this: a multi-signed account acts on keys
     * that may appear nowhere in its activation ancestry, so a single ladder
     * presented as the whole story is misleading. Surfacing the co-controllers
     * lets the reader follow a second lead instead.
     *
     * Every account has owner and active permissions listing itself, so the
     * subject is filtered out — what is left is non-empty only for genuinely
     * shared control. Addresses arrive base58 already because `getAccount` is
     * called with TronGrid's `visible` flag set.
     *
     * @param base58Address - The subject, excluded from its own controller list.
     * @param account - Account record whose permission keys to read.
     * @returns De-duplicated controller addresses, empty for a normal account.
     */
    private static resolveAccountControllers(
        base58Address: string,
        account: TronGridAccountResponse
    ): string[] {
        const permissions = [account.owner_permission, ...(account.active_permission ?? [])];
        const controllers = new Set<string>();
        for (const permission of permissions) {
            for (const key of permission?.keys ?? []) {
                if (key.address && key.address !== base58Address) {
                    controllers.add(key.address);
                }
            }
        }
        return [...controllers];
    }

    /**
     * Decide whether a candidate top-level transaction can be the account's
     * activation.
     *
     * Two independent tests, and a candidate must pass both. **What it does**: a
     * transaction type that cannot create an account never activated one, no
     * matter how close to creation it landed (see
     * {@link ACCOUNT_CREATING_CONTRACT_TYPES}). **When it happened**: a creating
     * transaction confirmed more than {@link ACTIVATION_CREATE_TIME_SKEW_MS}
     * after the account already existed is ordinary later funding rather than the
     * activation. Each test catches false edges the other lets through — a
     * delegation landing in the very next block passes the timestamp test, and a
     * transfer arriving years later passes the type test.
     *
     * The timestamp test is skipped, not failed, when the account carries no
     * `create_time`. Contract accounts have none, so requiring one would refuse
     * to resolve any deployed contract to its deployer; the type test still
     * applies and is what keeps that case honest.
     *
     * @param blockTimestamp - Block-confirmation time of the candidate transaction.
     * @param createTime - The account's creation stamp, or undefined when TronGrid
     *   carries none, which disables the proximity test alone.
     * @param contractType - Candidate's contract type, tested against the set of
     *   types that can create an account.
     * @returns True when the candidate may be attributed as the activator.
     */
    private static isPlausibleActivation(
        blockTimestamp: number,
        createTime: number | undefined,
        contractType: string | undefined
    ): boolean {
        const couldCreateAccount = ACCOUNT_CREATING_CONTRACT_TYPES.has(contractType ?? '');
        const withinCreationWindow =
            typeof createTime !== 'number' ||
            blockTimestamp - createTime <= ACTIVATION_CREATE_TIME_SKEW_MS;
        return couldCreateAccount && withinCreationWindow;
    }

    /**
     * Resolve an activator from the internal-transactions feed, why: an account
     * created by a contract — an exchange sweeper, a router, a batch disburser —
     * is funded by a TVM-level transfer that no top-level feed reports, so
     * {@link getActivatingTransaction} alone stops the ancestry climb at a wall
     * and reports a false origin. Reading the same activation from
     * {@link getAccountInternalTransactions} names the contract that paid for it
     * and lets the climb continue through it.
     *
     * How: take the oldest confirmed inbound, non-reverted, value-bearing
     * internal transfer and treat its sender as the activator. `only_to=true`
     * asks the provider for inbound rows alone, so the page cannot be filled
     * with the account's own outbound transfers and push the activating row past
     * the scan limit — which would report a contract-created account as having
     * no attributable activator at all. Rows are still filtered here rather than
     * trusting position, because a reverted or zero-value inbound row activates
     * nothing and the provider has no flag for either. The
     * candidate is then held to the same `create_time` proximity test the
     * top-level path uses ({@link ACTIVATION_CREATE_TIME_SKEW_MS}): a transfer
     * arriving long after the account already existed is ordinary later activity,
     * not the activation, and attributing it would trade one false edge for
     * another.
     *
     * The contract is only half the answer, so the parent transaction is read as
     * well and its signer recorded as {@link IActivatingTransaction.callerAddress}.
     * A contract is code and cannot own an account; the signer is the
     * key-controlled party that caused the execution and paid for it. Both are
     * genuine and neither is sufficient — the signer may be a relayer acting for
     * someone else, and the value may have been passed through the contract from
     * the signer rather than drawn from the contract's own balance, which this
     * feed cannot distinguish. Recording both is the only honest option, and it
     * costs one extra request on a path taken by roughly one account in fifty.
     *
     * @param base58Address - Account whose activator to resolve, base58 format.
     * @param facts - The subject's creation stamp and controllers, already fetched
     *        by the caller so this method adds no second `getAccount` call. An
     *        absent creation stamp disables the proximity test rather than
     *        rejecting the edge, there being nothing to disprove it with.
     * @returns The internal activating edge, or null when no inbound transfer
     *          qualifies — the genuinely unresolvable case.
     */
    private async resolveInternalActivator(
        base58Address: string,
        facts: IAccountActivationFacts
    ): Promise<IActivatingTransaction | null> {
        const response = await this.getAccountInternalTransactions<IAccountInternalTransactionsResponse>(base58Address, {
            only_confirmed: true,
            only_to: true,
            limit: INTERNAL_ACTIVATION_SCAN_LIMIT,
            order_by: 'block_timestamp,asc'
        });
        let result: IActivatingTransaction | null = null;
        for (const item of response.data ?? []) {
            if (item.data?.rejected) {
                continue;
            }
            // `call_value` maps asset → raw amount; key '_' is TRX (sun), any other
            // key a TRC10 id. A zero-value or empty map is a bare contract call,
            // which cannot have paid the account-creation fee.
            const movesValue = Object.values(item.data?.call_value ?? {})
                .some(amount => Number(amount) > 0);
            const recipient = TronGridClient.toBase58Address(item.to_address);
            const sender = TronGridClient.toBase58Address(item.from_address);
            const timestamp = item.block_timestamp;
            if (!movesValue || recipient !== base58Address || !sender || sender === base58Address || typeof timestamp !== 'number') {
                continue;
            }
            const arrivedAfterCreation =
                typeof facts.createTime === 'number' &&
                timestamp - facts.createTime > ACTIVATION_CREATE_TIME_SKEW_MS;
            if (!arrivedAfterCreation) {
                result = {
                    subjectAddress: base58Address,
                    activatorAddress: sender,
                    // The parent transaction hash, not `internal_tx_id`: consumers link
                    // this id to an explorer, and only the enclosing transaction has a
                    // page there. The internal hash is the fallback purely so a row
                    // TronGrid returns without a parent id still yields provenance.
                    txId: item.tx_id ?? item.internal_tx_id ?? '',
                    blockTimestamp: timestamp,
                    contractType: INTERNAL_ACTIVATION_CONTRACT_TYPE,
                    callerAddress: await this.resolveTransactionSigner(item.tx_id),
                    subjectControllers: facts.controllers,
                    creationTimeVerified: typeof facts.createTime === 'number'
                };
            }
            // The oldest qualifying row decides the outcome either way: if it failed
            // the proximity test, every later row is further from creation still.
            break;
        }
        return result;
    }

    /**
     * Resolve the key-controlled account that signed a transaction.
     *
     * Why the activation path needs it: an internal transfer names the contract
     * whose balance moved, and a contract cannot own anything. The signer of the
     * enclosing transaction is the party that ran that code and paid the energy,
     * so it is the account an ancestry climb should follow. It is deliberately not
     * presented as "the funder" — a relayer signs on someone else's behalf, and
     * the value may have originated with the signer rather than the contract.
     *
     * A failure returns undefined rather than throwing: the activation edge itself
     * is already resolved and useful, so losing the signer should cost the extra
     * lead, not the hop. The climb then falls back to the contract.
     * `getTransactionById` throws on a transport failure, so that failure is
     * caught and logged here.
     *
     * @param txId - Enclosing transaction hash, taken from the internal row.
     * @returns The signer in base58, or undefined when the transaction could not
     *   be read or carries no owner — both of which leave the edge intact.
     */
    private async resolveTransactionSigner(txId: string | undefined): Promise<string | undefined> {
        let signer: string | undefined;
        if (txId) {
            try {
                const transaction = await this.getTransactionById(txId);
                const owner = transaction?.raw_data?.contract?.[0]?.parameter?.value?.owner_address;
                signer = TronGridClient.toBase58Address(typeof owner === 'string' ? owner : null) ?? undefined;
            } catch (error) {
                logger.warn({ error, txId }, 'Could not read the parent transaction, so the activation edge has no signer');
            }
        }
        return signer;
    }

    /**
     * Execute a read-only smart contract call via triggerconstantcontract.
     *
     * No gas cost — used for querying contract state (e.g. allowance, balanceOf)
     * and for simulating a call to measure the energy it would use. A transport
     * failure, 5xx, or 429 is retried on the block-sync retry budget before the
     * error reaches the caller, so a single rate-limited reply does not fail it.
     *
     * @param payload - Contract call parameters (owner_address, contract_address, function_selector, parameter, visible)
     * @returns Trigger constant contract response with result data
     */
    async triggerConstantContract<T>(payload: Record<string, unknown>): Promise<T> {
        return retry(() => this.post<T>('/wallet/triggerconstantcontract', payload), {
            ...blockchainConfig.retry,
            onRetry: (attempt, error) =>
                logger.warn(
                    { attempt, error, contractAddress: payload.contract_address, functionSelector: payload.function_selector },
                    'Retrying TronGrid triggerconstantcontract'
                )
        });
    }

    /**
     * Read TRON's governance-set chain parameters, such as the energy fee.
     *
     * The chain parameters fetcher needs these every ten minutes and once at
     * startup, where a rate-limited reply must not stop the backend. The shared
     * queue gives the call the platform's API keys, its 200ms spacing, and the
     * same retries as block sync, so a passing 429 is retried instead of failing.
     *
     * @returns Every chain parameter as a key and value pair
     * @throws Error when every attempt fails
     */
    async getChainParameters(): Promise<TronGridChainParametersResponse> {
        return retry(() => this.post<TronGridChainParametersResponse>('/wallet/getchainparameters', {}), {
            ...blockchainConfig.retry,
            onRetry: (attempt, error) => logger.warn({ attempt, error }, 'Retrying TronGrid getChainParameters')
        });
    }

    /**
     * Send one POST to TronGrid through the shared, throttled request queue.
     *
     * Every TronGrid call goes through here so the 200ms gap and the key
     * rotation apply to all of them, and so API failures are rewritten into
     * errors that say what went wrong.
     *
     * @param path - The endpoint path, such as `/wallet/getblockbynum`.
     * @param payload - The request body TronGrid expects for that endpoint.
     * @param options - Set `exactIntegers` for a response whose int64 fields can
     *                  pass 2^53, so they arrive as exact decimal strings instead
     *                  of rounded numbers. See {@link parseJsonExactIntegers}.
     * @returns The parsed response body.
     */
    private async post<T>(path: string, payload: Record<string, unknown>, options: { exactIntegers?: boolean } = {}): Promise<T> {
        return enqueueRequest(async () => {
            try {
                const response = await httpClient.post<T>(`${BASE_URL}${path}`, payload, {
                    headers: buildHeaders(),
                    ...(options.exactIntegers ? EXACT_INTEGER_RESPONSE : {})
                });
                return response.data;
            } catch (error: unknown) {
                // Enhanced error handling to preserve API-specific error details
                if (error && typeof error === 'object') {
                    const err = error as { response?: { status?: number; data?: unknown }; code?: string; message?: string };

                    // Rate limit error (429)
                    if (err.response?.status === 429) {
                        const enhancedError = new Error('TronGrid API rate limit exceeded (HTTP 429). Too many requests. Consider adding more API keys or reducing request frequency.');
                        (enhancedError as { originalError?: unknown }).originalError = error;
                        throw enhancedError;
                    }

                    // SSL/TLS errors
                    if (err.code && (err.code.includes('SSL') || err.code.includes('TLS') || err.code === 'ERR_SSL_CIPHER_OPERATION_FAILED')) {
                        const enhancedError = new Error(`TLS/SSL cipher error (${err.code}): OpenSSL compatibility issue detected. This is a known issue in some development environments (WSL/OpenSSL 3.x).`) as Error & { code?: string; originalError?: unknown };
                        enhancedError.code = err.code;
                        enhancedError.originalError = error;
                        throw enhancedError;
                    }

                    // Network errors
                    if (err.code === 'ECONNREFUSED') {
                        const enhancedError = new Error('Network connection refused. Cannot reach TronGrid API (ECONNREFUSED). Check network connectivity.') as Error & { code?: string; originalError?: unknown };
                        enhancedError.code = 'ECONNREFUSED';
                        enhancedError.originalError = error;
                        throw enhancedError;
                    }

                    if (err.code === 'ETIMEDOUT') {
                        const enhancedError = new Error('Network connection timeout. TronGrid API request timed out (ETIMEDOUT).') as Error & { code?: string; originalError?: unknown };
                        enhancedError.code = 'ETIMEDOUT';
                        enhancedError.originalError = error;
                        throw enhancedError;
                    }

                    // API error response with data
                    if (err.response?.data) {
                        const apiError = err.response.data;
                        const message = typeof apiError === 'object' && apiError !== null && 'message' in apiError
                            ? String((apiError as { message: unknown }).message)
                            : JSON.stringify(apiError);
                        const enhancedError = new Error(`TronGrid API error (HTTP ${err.response.status}): ${message}`);
                        (enhancedError as { originalError?: unknown }).originalError = error;
                        throw enhancedError;
                    }
                }

                // Re-throw original error if we can't enhance it
                throw error;
            }
        });
    }

    static toBase58Address(hex?: string | null): string | null {
        if (!hex) {
            return null;
        }
        try {
            const normalized = hex.startsWith('0x') ? hex.slice(2) : hex;
            return tronWeb.address.fromHex(normalized);
        } catch (error) {
            logger.warn({ error, hex }, 'Failed to convert address from hex');
            return null;
        }
    }

    /**
     * Decode memo from TronGrid raw_data.data field.
     *
     * TronGrid returns memo data as a hex-encoded string.
     * Each pair of hex characters represents one byte of the original UTF-8 memo.
     *
     * @param data - Hex-encoded memo string from raw_data.data
     * @returns Decoded UTF-8 string, or null if empty/invalid
     */
    static decodeMemo(data?: string): string | null {
        if (!data) {
            return null;
        }
        try {
            const buffer = Buffer.from(data, 'hex');
            const memo = buffer.toString('utf8').replace(/\0+$/u, '').trim();
            return memo.length ? memo : null;
        } catch (error) {
            logger.warn({ error }, 'Failed to decode memo');
            return null;
        }
    }
}
