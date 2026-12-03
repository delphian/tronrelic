/**
 * @fileoverview The counterparty check's chain reads, over the `tron` ClickHouse database.
 *
 * The tools module's counterparty check investigates an address before a
 * visitor sends money to it or accepts money from it. Four of its signals come
 * from chain data, and this reader serves all four:
 *
 * - Direct contacts: who the address traded with, and how many transfers
 *   carried real value. Written here, because no wallet tool returns one row
 *   per counterparty with both directions counted.
 * - Flow: TRX and USDT traced two hops, through the trace flow tool's query.
 * - Lookalikes: addresses sharing the checked address's first and last four
 *   characters that traded with its contacts, the address poisoning pattern.
 * - Permission changes, through the permission changes tool's query.
 *
 * Every read runs as the check's own ClickHouse account and is charged to the
 * visitor's quota key. A read too big for a busy address is retried once over
 * the most recent week before it is reported as too large.
 *
 * @module backend/modules/blockchain/chain-query/CounterpartyChainReader
 */

import { COUNTERPARTY_LOOKALIKE_CONTACT_LIMIT } from '@/types';
import type {
    CounterpartyChainRead,
    CounterpartyFlowAsset,
    IAiTool,
    IAddressExplorerPermissionUpdate,
    ICounterpartyChainQuery,
    ICounterpartyChainReader,
    ICounterpartyContact,
    ICounterpartyContactsRead,
    ICounterpartyFlowNode,
    ICounterpartyFlowRead,
    ICounterpartyLookalikeMatch,
    ICounterpartyPermissionChangesDetail,
    IServiceRegistry,
    IToolHandlerContext
} from '@/types';
import { formatClickHouseDateTime64Utc } from '../../../lib/formatClickHouseDateTime64Utc.js';
import { CHAIN_DATA_DATABASE, CHAIN_DATA_RETENTION_DAYS, TRANSFER_TABLE } from '../chain-data/buildChainDataSchema.js';
import { logger } from '../logger.js';
import type { IChainCoverage } from './ChainCoverageReader.js';
import { parseWindow, type IChainWindow, type IWindowRules } from './chainQueryInput.js';
import { runChainQueryTool } from './chainQueryResponse.js';
import { createChainQueryToolkit, type IChainQueryToolkit } from './ChainQueryToolkit.js';
import { lookalikePattern, lookalikePatternSql } from './lookalikes.js';
import { toChainReadErrorReason } from './toChainReadErrorReason.js';
import { buildPermissionChangesTool } from './tools/buildPermissionChangesTool.js';
import { buildTraceFlowTool } from './tools/buildTraceFlowTool.js';
import { FINAL_READ_SETTINGS, USDT_CONTRACT } from './tools/chainQueryToolShared.js';

/** Days read when a full-history read is too large for a busy address. */
const FALLBACK_DAYS = 7;

/** Most counterparties the contacts read returns, busiest first. */
const CONTACT_LIMIT = 2_000;

/** Lookalikes kept per contact; one is enough to flag, a few help a person compare. */
const LOOKALIKES_PER_CONTACT = 5;

/**
 * Smallest transfer counted as carrying value, in base units: 1 TRX (SUN) or
 * 1 USDT (6 decimals). Address poisoning sends zero or dust, so a contact
 * with no transfer at this size has only ever exchanged spam with the address.
 */
const VALUE_THRESHOLD_RAW = 1_000_000;

/** Hours of history the flow trace follows, the trace tool's own maximum. */
const FLOW_HOURS = 168;

/** Hops the flow trace follows. */
const FLOW_HOPS = 2;

/** Edges kept per address at each hop. */
const FLOW_BRANCHES = 5;

/** Permission updates read; the signal needs only the count and the newest one. */
const PERMISSION_LIMIT = 50;

/** The two assets the flow is traced in, with the token argument the trace tool takes. */
const FLOW_ASSETS: ReadonlyArray<{ asset: CounterpartyFlowAsset; token: string }> = [
    { asset: 'usdt', token: USDT_CONTRACT },
    { asset: 'trx', token: 'TRX' }
];

/** The tool instances the reader calls. */
export interface ICounterpartyChainTools {
    /** `blockchain-trace-flow`, built for the check's account. */
    flow: IAiTool;
    /** `blockchain-permission-changes`, built with a window covering the whole retention. */
    permissions: IAiTool;
}

/** One row of the contacts query. */
interface IContactRow {
    counterparty: string;
    sent: string | number;
    received: string | number;
    value_sent: string | number;
    value_received: string | number;
    total: string | number;
}

/** One row of the lookalikes query: one contact and one lookalike it traded with. */
interface ILookalikeRow {
    contact: string;
    lookalike: string;
    value_transfers: string | number;
}

/**
 * Turn a tool envelope into a read result.
 *
 * The envelope comes from `runChainQueryTool`, whether a registered tool's
 * handler or this reader's own query produced it, so its shape is known. A
 * failure the visitor cannot act on is logged, because it means this code
 * sent arguments the query refused.
 *
 * A successful envelope whose window holds no stored block is reported as a
 * failed read. Every chain signal grades the absence of a finding as `clear`,
 * so an empty answer over history ClickHouse never stored would tell the
 * visitor an address is clean when nothing was looked at. The test is
 * deliberately "no blocks at all" rather than "every block": the window is
 * the whole retention, and one ingest gap anywhere in it would otherwise
 * switch every chain signal off.
 *
 * @param response - The envelope, which carries the coverage of its window.
 * @param pick - Copies the read's own data out of a successful envelope.
 * @returns The data, or the reason the read failed.
 */
function toChainRead<T>(response: unknown, pick: (payload: Record<string, unknown>) => T): CounterpartyChainRead<T> {
    const payload = (response ?? {}) as Record<string, unknown>;
    let read: CounterpartyChainRead<T>;
    if (payload.success === true) {
        // A missing coverage field fails closed for the same reason.
        const coverage = payload.coverage as IChainCoverage | undefined;
        read = coverage === undefined || coverage.presentBlocks === 0
            ? { status: 'error', reason: 'incomplete-history' }
            : { status: 'ok', data: pick(payload) };
    } else {
        const reason = toChainReadErrorReason(payload.errorKind, payload.errorReason);
        if (reason === 'failed') {
            logger.warn({ errorKind: payload.errorKind, error: payload.error }, 'Counterparty check chain read failed');
        }
        read = { status: 'error', reason };
    }
    return read;
}

/**
 * Group the lookalikes query's pair rows into one match per contact.
 *
 * The query returns one row per contact and lookalike, ordered with the
 * lookalikes that moved value first, so keeping the first few per contact
 * never drops the evidence the grader decides the role from.
 *
 * @param rows - The query's rows, ordered by contact, then value transfers descending.
 * @returns One match per contact, with both lists sorted for a stable display.
 */
function groupLookalikeRows(rows: readonly ILookalikeRow[]): ICounterpartyLookalikeMatch[] {
    const byContact = new Map<string, ICounterpartyLookalikeMatch>();
    for (const row of rows) {
        let match = byContact.get(row.contact);
        if (!match) {
            match = { contact: row.contact, lookalikes: [], valueLookalikes: [] };
            byContact.set(row.contact, match);
        }
        if (match.lookalikes.length < LOOKALIKES_PER_CONTACT) {
            match.lookalikes.push(row.lookalike);
            if (Number(row.value_transfers) > 0) {
                match.valueLookalikes.push(row.lookalike);
            }
        }
    }
    return [...byContact.values()].map(match => ({
        contact: match.contact,
        lookalikes: [...match.lookalikes].sort(),
        valueLookalikes: [...match.valueLookalikes].sort()
    }));
}

/**
 * Reads the chain facts the counterparty check grades an address on.
 */
export class CounterpartyChainReader implements ICounterpartyChainReader {
    /**
     * @param toolkit - Opens sessions for this reader's own queries.
     * @param tools - The tool instances whose queries it reuses.
     * @param retentionDays - How many days of chain data are stored.
     */
    constructor(
        private readonly toolkit: IChainQueryToolkit,
        private readonly tools: ICounterpartyChainTools,
        public readonly retentionDays: number
    ) {}

    /**
     * Read every direct counterparty of the address with its transfer counts.
     *
     * Zero-value transfers are counted, because the impersonation signal needs
     * to see contacts that only ever exchanged spam with the address.
     *
     * @param query - The address and quota key.
     * @returns The busiest counterparties first, with the total number of them.
     */
    async contacts(query: ICounterpartyChainQuery): Promise<CounterpartyChainRead<ICounterpartyContactsRead>> {
        return this.withFallback((days) => this.readContacts(query, days));
    }

    /**
     * Trace USDT and TRX two hops from the address and list every address reached.
     *
     * Both traces must succeed. Reporting one asset's trace alone would let a
     * check read as clear when the other asset was never looked at. A trace a
     * limit cut short is still reported, with `complete` set to false.
     *
     * @param query - The address and quota key.
     * @param trace - `forward` for where funds went, `backward` for where they came from.
     * @returns Each address reached, nearest first, at the fewest hops any path reached it.
     */
    async flow(query: ICounterpartyChainQuery, trace: 'forward' | 'backward'): Promise<CounterpartyChainRead<ICounterpartyFlowRead>> {
        const reads = await Promise.all(FLOW_ASSETS.map(async ({ asset, token }) => {
            const response = await this.tools.flow.handler(
                { address: query.address, token, direction: trace, hops: FLOW_HOPS, branches: FLOW_BRANCHES, minAmount: '1', hours: FLOW_HOURS },
                undefined,
                this.context(query)
            );
            // A hop stopped by a read limit still answers success with the graph
            // so far and a stoppedReason, so completeness is read from that field.
            // The trace's own branch cap is deliberately not read as incomplete.
            // Each node carries branchesAvailable, which exceeds FLOW_BRANCHES
            // for nearly any active address, so treating it as incomplete would
            // make this signal not-checked on almost every check and lose the
            // hits the largest branches do find. The visitor-facing wording says
            // the trace follows the largest flows instead.
            return toChainRead(response, (payload) => ({
                complete: payload.stoppedReason === undefined,
                nodes: ((payload.nodes ?? []) as Array<{ address: string; hop: number }>)
                    .filter(node => node.hop > 0)
                    .map((node): ICounterpartyFlowNode => ({ address: node.address, hops: node.hop, asset }))
            }));
        }));

        const failed = reads.find(read => read.status === 'error');
        let result: CounterpartyChainRead<ICounterpartyFlowRead>;
        if (failed && failed.status === 'error') {
            result = failed;
        } else {
            const nearest = new Map<string, ICounterpartyFlowNode>();
            let complete = true;
            for (const read of reads) {
                if (read.status === 'ok') {
                    complete = complete && read.data.complete;
                    for (const node of read.data.nodes) {
                        const known = nearest.get(node.address);
                        if (!known || node.hops < known.hops) {
                            nearest.set(node.address, node);
                        }
                    }
                }
            }
            const nodes = [...nearest.values()].sort((a, b) => a.hops - b.hops || a.address.localeCompare(b.address));
            result = { status: 'ok', data: { nodes, windowHours: FLOW_HOURS, complete } };
        }
        return result;
    }

    /**
     * Find addresses resembling the checked one among its contacts' counterparties.
     *
     * The poisoning pattern is two addresses with the same first and last four
     * characters trading with the same wallet. Whether the checked address is
     * the imitator or the imitated one is decided by the caller, from which of
     * the two moved real value with that contact, so each match also lists
     * which lookalikes moved value with the contact.
     *
     * @param query - The address and quota key.
     * @param contacts - The contacts to search, busiest first; only the first 200 are used.
     * @returns One entry per contact that traded with at least one lookalike.
     */
    async lookalikes(query: ICounterpartyChainQuery, contacts: readonly string[]): Promise<CounterpartyChainRead<ICounterpartyLookalikeMatch[]>> {
        // Capped so the query's `IN` list stays short; the check reports the same cap.
        const searched = contacts.slice(0, COUNTERPARTY_LOOKALIKE_CONTACT_LIMIT);
        let result: CounterpartyChainRead<ICounterpartyLookalikeMatch[]> = { status: 'ok', data: [] };
        if (searched.length > 0) {
            result = await this.withFallback((days) => this.readLookalikes(query, searched, days));
        }
        return result;
    }

    /**
     * Read the address's permission updates over the stored history.
     *
     * @param query - The address and quota key.
     * @returns How many updates there were and who controlled the account after the newest.
     */
    async permissionChanges(query: ICounterpartyChainQuery): Promise<CounterpartyChainRead<ICounterpartyPermissionChangesDetail>> {
        return this.withFallback(async (days) => {
            const response = await this.tools.permissions.handler(
                { view: 'updates', address: query.address, hours: days * 24, limit: PERMISSION_LIMIT },
                undefined,
                this.context(query)
            );
            return toChainRead(response, (payload): ICounterpartyPermissionChangesDetail => {
                const updates = (payload.updates ?? []) as IAddressExplorerPermissionUpdate[];
                const newest = updates[0];
                return {
                    updates: updates.length,
                    lastChangeAt: newest?.time ?? null,
                    lastOwnerControl: newest?.ownerControl ?? null,
                    windowDays: days
                };
            });
        });
    }

    /**
     * Run a read over the whole retention, and again over the last week if that was too large.
     *
     * A busy address can have more history than one query may scan. A week of
     * it still answers the question for most checks, and the result says how
     * many days it covers.
     *
     * @param read - The read, given the number of days to cover.
     * @returns The first read that did not fail for size, or the last failure.
     */
    private async withFallback<T>(read: (days: number) => Promise<CounterpartyChainRead<T>>): Promise<CounterpartyChainRead<T>> {
        let result = await read(this.retentionDays);
        if (result.status === 'error' && result.reason === 'too-large' && this.retentionDays > FALLBACK_DAYS) {
            result = await read(FALLBACK_DAYS);
        }
        return result;
    }

    /**
     * Query one row per counterparty over the given span.
     *
     * @param query - The address and quota key.
     * @param days - How many days back to read.
     * @returns The contacts read.
     */
    private async readContacts(query: ICounterpartyChainQuery, days: number): Promise<CounterpartyChainRead<ICounterpartyContactsRead>> {
        const response = await runChainQueryTool(this.toolkit, this.context(query), 'counterparty-check:contacts', async (session) => {
            const window = this.window(days);
            const rows = await session.query<IContactRow>(
                `SELECT
    counterparty,
    countIf(direction = 'out') AS sent,
    countIf(direction = 'in') AS received,
    countIf(direction = 'out' AND amount >= {threshold:UInt64}
        AND (asset_type = 'trx' OR (asset_type = 'trc20' AND token = {usdt:String}))) AS value_sent,
    countIf(direction = 'in' AND amount >= {threshold:UInt64}
        AND (asset_type = 'trx' OR (asset_type = 'trc20' AND token = {usdt:String}))) AS value_received,
    count() OVER () AS total
FROM ${CHAIN_DATA_DATABASE}.${TRANSFER_TABLE} FINAL
WHERE address = {address:String}
  AND counterparty != {address:String}
  AND block_timestamp >= {from:DateTime64(3, 'UTC')}
  AND block_timestamp < {to:DateTime64(3, 'UTC')}
GROUP BY counterparty
ORDER BY count() DESC, counterparty
LIMIT {limit:UInt32}`,
                {
                    address: query.address,
                    usdt: USDT_CONTRACT,
                    threshold: VALUE_THRESHOLD_RAW,
                    from: formatClickHouseDateTime64Utc(window.from),
                    to: formatClickHouseDateTime64Utc(window.to),
                    limit: CONTACT_LIMIT
                }
            );
            // Coverage last: a contacts query ClickHouse refuses as too large
            // is retried over a shorter window, and reading coverage first
            // would spend a read on a window the retry abandons.
            return { rows, coverage: await this.toolkit.coverage.read(session, window) };
        });
        return toChainRead(response, (payload): ICounterpartyContactsRead => {
            const rows = (payload.rows ?? []) as IContactRow[];
            return {
                contacts: rows.map((row): ICounterpartyContact => ({
                    address: row.counterparty,
                    sent: Number(row.sent),
                    received: Number(row.received),
                    valueSent: Number(row.value_sent),
                    valueReceived: Number(row.value_received)
                })),
                total: Number(rows[0]?.total ?? 0),
                windowDays: days
            };
        });
    }

    /**
     * Query the contacts' counterparties that share the checked address's pattern.
     *
     * The filter on `address` uses the table's sort key, so the scan is
     * limited to the listed contacts' own rows. The pattern filter is written
     * with `lookalikePatternSql('counterparty')`, the expression
     * `_transfer`'s `idx_counterparty_pattern` skip index is built on, so
     * within those rows ClickHouse skips every granule holding no
     * counterparty with the pattern. Without that, an exchange among the
     * contacts puts the read over the account's row limit. The index is used
     * under `FINAL` only with `FINAL_READ_SETTINGS`, which also keeps the
     * merge to one daily partition at a time.
     *
     * @param query - The address and quota key.
     * @param contacts - The contacts to search.
     * @param days - How many days back to read.
     * @returns The matches read.
     */
    private async readLookalikes(query: ICounterpartyChainQuery, contacts: readonly string[], days: number): Promise<CounterpartyChainRead<ICounterpartyLookalikeMatch[]>> {
        const response = await runChainQueryTool(this.toolkit, this.context(query), 'counterparty-check:lookalikes', async (session) => {
            const window = this.window(days);
            const rows = await session.query<ILookalikeRow>(
                `SELECT
    address AS contact,
    counterparty AS lookalike,
    countIf(amount >= {threshold:UInt64}
        AND (asset_type = 'trx' OR (asset_type = 'trc20' AND token = {usdt:String}))) AS value_transfers
FROM ${CHAIN_DATA_DATABASE}.${TRANSFER_TABLE} FINAL
WHERE address IN {contacts:Array(String)}
  AND counterparty != {address:String}
  AND ${lookalikePatternSql('counterparty')} = {pattern:String}
  AND block_timestamp >= {from:DateTime64(3, 'UTC')}
  AND block_timestamp < {to:DateTime64(3, 'UTC')}
GROUP BY address, counterparty
ORDER BY address, value_transfers DESC, counterparty
${FINAL_READ_SETTINGS}`,
                {
                    contacts: [...contacts],
                    address: query.address,
                    pattern: lookalikePattern(query.address),
                    usdt: USDT_CONTRACT,
                    threshold: VALUE_THRESHOLD_RAW,
                    from: formatClickHouseDateTime64Utc(window.from),
                    to: formatClickHouseDateTime64Utc(window.to)
                }
            );
            return { rows, coverage: await this.toolkit.coverage.read(session, window) };
        });
        return toChainRead(response, (payload) => groupLookalikeRows((payload.rows ?? []) as ILookalikeRow[]));
    }

    /**
     * The window ending now and reaching back the given number of days, clamped to retention.
     *
     * @param days - How many days back.
     * @returns The window.
     */
    private window(days: number): IChainWindow {
        const rules: IWindowRules = { defaultHours: days * 24, maxHours: this.retentionDays * 24 };
        return parseWindow({ hours: days * 24 }, rules, this.toolkit.now(), this.retentionDays);
    }

    /**
     * The handler context that charges a read to the visitor's quota key.
     *
     * The trigger path is `programmatic` because no model is involved.
     *
     * @param query - Carries the quota key.
     * @returns The context.
     */
    private context(query: ICounterpartyChainQuery): IToolHandlerContext {
        return { triggerPath: 'programmatic', quotaKey: query.quotaKey };
    }
}

/**
 * Build the counterparty check's reader from the service registry.
 *
 * The tools resolve ClickHouse accounts, address tags, and price history from
 * the registry on each call, so this can run before those modules publish.
 *
 * @param serviceRegistry - Where the toolkit finds ClickHouse accounts, tags, and prices.
 * @param accountId - The managed ClickHouse account the check reads as.
 * @returns The reader.
 */
export function createCounterpartyChainReader(serviceRegistry: IServiceRegistry, accountId: string): CounterpartyChainReader {
    const toolkit = createChainQueryToolkit(serviceRegistry, {}, { accountId });
    const options = { addressWindowRules: { defaultHours: 168, maxHours: CHAIN_DATA_RETENTION_DAYS * 24 } };
    return new CounterpartyChainReader(
        toolkit,
        {
            flow: buildTraceFlowTool(toolkit),
            permissions: buildPermissionChangesTool(toolkit, options)
        },
        CHAIN_DATA_RETENTION_DAYS
    );
}
