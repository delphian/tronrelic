/**
 * @fileoverview The fees paid check's chain reads, over the `tron` ClickHouse database.
 *
 * The tools module's fees paid check shows what one wallet burned in fees for
 * its contract calls. Both reads it needs are written here:
 *
 * - Window: the span of stored blocks that had transactions and a receipt
 *   for each, which is as far back as any answer can reach.
 * - Burn: the wallet's contract calls joined to their receipts.
 *
 * How the burn read joins two tables: `transaction_info` holds each receipt's
 * energy figures but not who signed the transaction, and it is sorted by
 * block. `trigger_smart_contract` holds who signed each contract call and is
 * sorted by signer, so one wallet's calls are cheap to find there. The read
 * takes the wallet's calls from the second table, then their receipts from
 * the first by block number, its sort key, and by transaction id.
 *
 * Every read runs as the check's own ClickHouse account and is charged to the
 * caller's quota key, so the account's limits bound each query.
 *
 * @module backend/modules/blockchain/chain-query/FeesPaidChainReader
 */

import type {
    FeesPaidChainRead,
    IFeesPaidBurnQuery,
    IFeesPaidChainBurn,
    IFeesPaidChainReader,
    IFeesPaidWindow,
    IServiceRegistry,
    IToolHandlerContext
} from '@/types';
import { formatClickHouseDateTime64Utc } from '../../../lib/formatClickHouseDateTime64Utc.js';
import { CHAIN_DATA_DATABASE } from '../chain-data/buildChainDataSchema.js';
import { runChainQueryTool } from './chainQueryResponse.js';
import { createChainQueryToolkit, type IChainQueryToolkit } from './ChainQueryToolkit.js';
import { fromClickHouseTime } from './clickHouseTime.js';
import { toChainReadErrorReason } from './toChainReadErrorReason.js';

/** One day in milliseconds, for turning the span into a day count. */
const DAY_MS = 86_400_000;

/** SUN in one TRX. Receipts store fees in SUN. */
const SUN_PER_TRX = 1_000_000;

/** The window query's single row. ClickHouse returns 64-bit counts as strings. */
interface IWindowRow {
    start: string;
    end: string;
    blocks: string | number;
}

/** The call count query's single row. */
interface ICallCountRow {
    calls: string | number;
}

/** The burn query's single row. */
interface IBurnRow {
    transactions: string | number;
    burning_transactions: string | number;
    energy_fee_sun: string | number;
    burned_energy: string | number;
    covered_energy: string | number;
    net_fee_sun: string | number;
    oldest_call_at: string | null;
}

/**
 * The span of stored blocks that had transactions and a receipt for each of
 * them. Only those blocks count, because every fee figure comes from a
 * receipt.
 *
 * Empty blocks are left out even though block sync marks them
 * `_receipts_fetched`. A block with no transactions is recorded as complete
 * whether or not receipts are being collected, so counting it would let a
 * deployment that collects none report a span of history holding no receipt
 * at all, and the check would then tell an active wallet it signed no
 * contract calls.
 *
 * `block` holds one small row per block, so this reads a few hundred
 * thousand rows at most.
 */
const WINDOW_SQL = `
SELECT min(timestamp) AS start, max(timestamp) AS end, count() AS blocks
FROM ${CHAIN_DATA_DATABASE}.block
WHERE _receipts_fetched AND transaction_count > 0`;

/** How many contract calls the wallet signed in the span, including those past the limit. */
const CALL_COUNT_SQL = `
SELECT uniqExact(tx_id) AS calls
FROM ${CHAIN_DATA_DATABASE}.trigger_smart_contract
WHERE owner_address = {address:String}
  AND block_timestamp >= {since:DateTime64(3, 'UTC')}
  AND block_timestamp <= {until:DateTime64(3, 'UTC')}`;

/**
 * The fees of the wallet's newest calls. Each receipt is read once per
 * transaction id with `any()`, because the tables collapse a block written
 * twice only when their parts merge, and summing before that would count the
 * duplicate. Energy paid for by burning is the total used minus what the
 * wallet's own energy and the contract's energy covered.
 */
const BURN_SQL = `
WITH calls AS (
    SELECT tx_id, max(block_number) AS block_number, max(block_timestamp) AS at
    FROM ${CHAIN_DATA_DATABASE}.trigger_smart_contract
    WHERE owner_address = {address:String}
      AND block_timestamp >= {since:DateTime64(3, 'UTC')}
      AND block_timestamp <= {until:DateTime64(3, 'UTC')}
    GROUP BY tx_id
    ORDER BY at DESC
    LIMIT {limit:UInt32}
)
SELECT
    count() AS transactions,
    countIf(energy_fee > 0) AS burning_transactions,
    sum(energy_fee) AS energy_fee_sun,
    sum(burned_energy) AS burned_energy,
    sum(covered_energy) AS covered_energy,
    sum(net_fee) AS net_fee_sun,
    (SELECT toString(min(at)) FROM calls) AS oldest_call_at
FROM (
    SELECT
        tx_id,
        any(receipt_energy_fee) AS energy_fee,
        any(greatest(receipt_energy_usage_total - receipt_energy_usage - receipt_origin_energy_usage, 0)) AS burned_energy,
        any(receipt_energy_usage) AS covered_energy,
        any(receipt_net_fee) AS net_fee
    FROM ${CHAIN_DATA_DATABASE}.transaction_info
    WHERE block_number IN (SELECT block_number FROM calls)
      AND tx_id IN (SELECT tx_id FROM calls)
      AND block_timestamp >= {since:DateTime64(3, 'UTC')}
      AND block_timestamp <= {until:DateTime64(3, 'UTC')}
    GROUP BY tx_id
)`;

/** Read a numeric column ClickHouse may have sent as a string; zero when missing or not a number. */
function toNumber(value: string | number | null | undefined): number {
    const parsed = Number(value ?? 0);
    return Number.isFinite(parsed) ? parsed : 0;
}

/** Convert a ClickHouse datetime to an ISO 8601 string with milliseconds, as the check's answer carries it. */
function toIsoTime(value: string): string {
    return new Date(fromClickHouseTime(value)).toISOString();
}

/**
 * Turn a `runChainQueryTool` envelope into a read result.
 *
 * Nothing is logged here. The session logs every query a limit stopped or
 * ClickHouse refused, and the runner logs anything unexpected, each with the
 * reader name passed to it.
 *
 * @param response - The envelope the runner returned.
 * @param pick - Copies the read's own data out of a successful envelope.
 * @returns The data, or the reason the read failed.
 */
function toChainRead<T>(response: Record<string, unknown>, pick: (payload: Record<string, unknown>) => T): FeesPaidChainRead<T> {
    let read: FeesPaidChainRead<T>;
    if (response.success === true) {
        read = { status: 'ok', data: pick(response) };
    } else {
        read = { status: 'error', reason: toChainReadErrorReason(response.errorKind, response.errorReason) };
    }
    return read;
}

/**
 * Reads the chain facts the fees paid check reports.
 */
export class FeesPaidChainReader implements IFeesPaidChainReader {
    /**
     * @param toolkit - Opens the sessions the queries run in, as the check's ClickHouse account.
     */
    constructor(private readonly toolkit: IChainQueryToolkit) {}

    /**
     * Read the span of stored blocks that carry receipts.
     *
     * The span comes from the stored blocks, never from a configured number
     * of days, so the check reaches as far back as the data does when the
     * retention setting changes.
     *
     * @param quotaKey - The id the read is charged to.
     * @returns The span, null when no block with receipts is stored, or why the read failed.
     */
    async window(quotaKey: string): Promise<FeesPaidChainRead<IFeesPaidWindow | null>> {
        const response = await runChainQueryTool(this.toolkit, this.context(quotaKey), 'fees-paid:window', async (session) => ({
            rows: await session.query<IWindowRow>(WINDOW_SQL, {})
        }));
        return toChainRead(response, (payload): IFeesPaidWindow | null => {
            const row = ((payload.rows ?? []) as IWindowRow[])[0];
            let window: IFeesPaidWindow | null = null;
            if (row && toNumber(row.blocks) > 0) {
                const start = toIsoTime(row.start);
                const end = toIsoTime(row.end);
                window = {
                    start,
                    end,
                    days: Math.max(1, Math.round((Date.parse(end) - Date.parse(start)) / DAY_MS))
                };
            }
            return window;
        });
    }

    /**
     * Sum the fees of one wallet's newest contract calls inside a span.
     *
     * The address is passed as a bound parameter, never written into the SQL.
     * The two queries share one session, so both are stopped by the same
     * deadline and a failure of either fails the read.
     *
     * @param query - The wallet, the span, the call limit, and the quota key.
     * @returns The figures, all zero when the wallet signed no calls, or why the read failed.
     */
    async burn(query: IFeesPaidBurnQuery): Promise<FeesPaidChainRead<IFeesPaidChainBurn>> {
        const params = {
            address: query.address,
            since: formatClickHouseDateTime64Utc(query.since),
            until: formatClickHouseDateTime64Utc(query.until),
            limit: query.limit
        };
        const response = await runChainQueryTool(this.toolkit, this.context(query.quotaKey), 'fees-paid:burn', async (session) => {
            const [countRows, burnRows] = await Promise.all([
                session.query<ICallCountRow>(CALL_COUNT_SQL, params),
                session.query<IBurnRow>(BURN_SQL, params)
            ]);
            return { countRows, burnRows };
        });
        return toChainRead(response, (payload): IFeesPaidChainBurn => {
            const row = ((payload.burnRows ?? []) as IBurnRow[])[0];
            const calls = ((payload.countRows ?? []) as ICallCountRow[])[0];
            const transactions = toNumber(row?.transactions);
            return {
                transactions,
                burningTransactions: toNumber(row?.burning_transactions),
                energyFeeTrx: toNumber(row?.energy_fee_sun) / SUN_PER_TRX,
                burnedEnergy: toNumber(row?.burned_energy),
                coveredEnergy: toNumber(row?.covered_energy),
                bandwidthFeeTrx: toNumber(row?.net_fee_sun) / SUN_PER_TRX,
                callsInWindow: toNumber(calls?.calls),
                oldestCallAt: transactions > 0 && row?.oldest_call_at ? toIsoTime(row.oldest_call_at) : null
            };
        });
    }

    /**
     * The handler context that charges a read to the caller's quota key.
     *
     * The trigger path is `programmatic` because no model is involved.
     *
     * @param quotaKey - The id the read is charged to.
     * @returns The context.
     */
    private context(quotaKey: string): IToolHandlerContext {
        return { triggerPath: 'programmatic', quotaKey };
    }
}

/**
 * Build the fees paid check's reader from the service registry.
 *
 * The toolkit resolves the ClickHouse accounts service from the registry on
 * each call, so this can run before that module publishes it.
 *
 * @param serviceRegistry - Where the toolkit finds the ClickHouse accounts service.
 * @param accountId - The managed ClickHouse account the check reads as.
 * @returns The reader.
 */
export function createFeesPaidChainReader(serviceRegistry: IServiceRegistry, accountId: string): FeesPaidChainReader {
    return new FeesPaidChainReader(createChainQueryToolkit(serviceRegistry, {}, { accountId }));
}
