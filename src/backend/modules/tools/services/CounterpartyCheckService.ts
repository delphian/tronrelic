/**
 * @fileoverview Runs the counterparty check: gathers every read about one
 * address and grades it for a visitor about to send money to it or receive
 * money from it.
 *
 * A signed-out visitor gets the reduced check: the platform's own tags and
 * the live account record, which cost one TronGrid call. Chain reads,
 * TronScan, and owner control need a signed-in visitor, because each check
 * spends ClickHouse time charged to that visitor's own hourly quota, and
 * TronScan calls spend the deployment's API key.
 *
 * A report is reused for five minutes, by address, direction, and tier, so a
 * page reload or a shared link costs no read at all. The account record is
 * also kept on its own for five minutes, by address alone. It is the same for
 * every direction and tier, and it is the check's only call on the TronGrid
 * queue live block sync shares, so a check that needs a new report still adds
 * no call to that queue.
 *
 * Every read that fails becomes a `not-checked` signal with its reason. A
 * failed read never turns into `clear`, and never fails the whole check. A
 * report holding a failed read is never reused.
 */

import {
    COUNTERPARTY_SIGNAL_ORDER,
    type CounterpartyChainRead,
    type CounterpartyDirection,
    type CounterpartyNotCheckedReason,
    type CounterpartySignal,
    type ICounterpartyChainQuery,
    type ICounterpartyChainReader,
    type ICounterpartyCheckAdminStatus,
    type ICounterpartyCheckResult,
    type ICounterpartyCheckSettings,
    type ICounterpartyContactsRead,
    type ICounterpartyFlowRead,
    type ICounterpartyLookalikeMatch,
    type ICounterpartyPermissionChangesDetail,
    type ISystemLogService
} from '@/types';
import { ExpiringCache } from '../lib/ExpiringCache.js';
import type { CounterpartyCheckSettingsStore } from './CounterpartyCheckSettingsStore.js';
import type { CounterpartySignalGrader, CounterpartyTronScanOutcome } from './CounterpartySignalGrader.js';
import type { ICounterpartyAccountFacts } from './ICounterpartyAccountFacts.js';
import type { ICounterpartyAccountSource } from './ICounterpartyAccountSource.js';
import type { ICounterpartySecuritySource } from './ICounterpartySecuritySource.js';
import type { ICounterpartyTagSource } from './ICounterpartyTagSource.js';

/**
 * How long one report is reused.
 *
 * A visitor reloading the page, or a shared link opened by several people,
 * then costs no ClickHouse read, TronScan call, or tag lookup. The time is
 * counted from when the account record behind the report was read. That is
 * earlier than the check when the record was itself reused, so no signal in
 * a reused report is more than five minutes old.
 */
export const COUNTERPARTY_REPORT_TTL_MS = 5 * 60_000;

/** The most reports kept. The oldest is dropped first, so memory stays bounded. */
export const COUNTERPARTY_REPORT_CACHE_SIZE = 500;

/**
 * How long one address's account record is reused.
 *
 * The record is the check's only TronGrid call, and it goes on the request
 * queue live block sync shares. A visitor who checks the other direction, or
 * signs in and has the form run the check again, needs a new report but not
 * a new record, so they cost that queue nothing. The record is the same for
 * every direction and for signed-in and signed-out visitors, so they all
 * share it.
 */
export const COUNTERPARTY_ACCOUNT_TTL_MS = 5 * 60_000;

/** The most account records kept. The oldest is dropped first, so memory stays bounded. */
export const COUNTERPARTY_ACCOUNT_CACHE_SIZE = 500;

/**
 * The reasons a signal did not run that still leave its report reusable.
 *
 * Each is a settled fact a second check would give again: the visitor's tier,
 * which is part of the key a report is kept under, a property of the address,
 * or an operator setting. Every other reason is a read that failed. A report
 * holding one is never kept, so one visitor's used-up quota or a passing
 * outage is not served to the next visitor. A reason added to the type later
 * counts as a failed read until it is listed here.
 */
const SETTLED_NOT_CHECKED_REASONS: ReadonlySet<CounterpartyNotCheckedReason> = new Set<CounterpartyNotCheckedReason>([
    'sign-in',
    'not-applicable',
    'disabled',
    'not-configured'
]);

/** What the service needs, passed in so tests can replace each source. */
export interface ICounterpartyCheckServiceDependencies {
    /** Live account records from TronGrid. */
    accounts: ICounterpartyAccountSource;
    /** TronScan's flags. */
    security: ICounterpartySecuritySource;
    /** The platform's address tags. */
    tags: ICounterpartyTagSource;
    /** The chain reads over ClickHouse, run as the check's own account. */
    chain: ICounterpartyChainReader;
    /** The operator settings edited on `/system/tools`. */
    settings: CounterpartyCheckSettingsStore;
    /** The grading rules. */
    grader: CounterpartySignalGrader;
    /** Logger for reads that failed unexpectedly. */
    logger: ISystemLogService;
    /** Current time in epoch milliseconds; injected so tests are stable. */
    now?: () => number;
}

/** One check request, after the controller has validated the address. */
export interface ICounterpartyCheckRequest {
    /** The base58 address to investigate. */
    address: string;
    /** Whether the visitor is about to send to it or receive from it. */
    direction: CounterpartyDirection;
    /** The signed-in visitor's user id, the quota key for chain reads; null when signed out. */
    userId: string | null;
}

/** The chain reads a signed-in check gathers. */
interface IChainReads {
    contacts: CounterpartyChainRead<ICounterpartyContactsRead>;
    flow: CounterpartyChainRead<ICounterpartyFlowRead>;
    lookalikes: CounterpartyChainRead<ICounterpartyLookalikeMatch[]> | null;
    permissions: CounterpartyChainRead<ICounterpartyPermissionChangesDetail>;
}

/** One account record and when it was read. */
interface IAccountRead {
    /** The record, or null when the lookup failed. */
    facts: ICounterpartyAccountFacts | null;
    /** When TronGrid gave the record, in epoch milliseconds. Earlier than the check when the record was reused. */
    readAt: number;
}

/** A report and the time its reuse is counted from. */
interface IComputedReport {
    /** The graded report, as the visitor receives it. */
    report: ICounterpartyCheckResult;
    /** When the account record behind the report was read, in epoch milliseconds. */
    accountReadAt: number;
}

/**
 * Runs and grades counterparty checks, and serves the check's admin settings.
 */
export class CounterpartyCheckService {
    private readonly now: () => number;

    /**
     * Reports by address, direction, and tier, reused for five minutes. Only
     * a report in which every read succeeded is stored. Every visitor given a
     * stored report is handed the same object, so callers must only read it.
     */
    private readonly reports: ExpiringCache<ICounterpartyCheckResult>;

    /**
     * Account records by address, reused for five minutes. Only a record that
     * was read is stored, never a failed lookup. Every check of the address
     * is handed the same stored record, so the grading must only read it.
     */
    private readonly accountReads: ExpiringCache<IAccountRead>;

    /**
     * How many times the settings have been saved.
     *
     * A check reads the settings before its reads and stores its report after
     * them, so a save can land in between: it clears the stored reports, and
     * the finishing check would otherwise put one graded under the old
     * settings back. A check captures this number before it starts and stores
     * its report only while the number still matches.
     */
    private settingsRevision = 0;

    /**
     * @param deps - The sources, settings, grading rules, and logger.
     */
    constructor(private readonly deps: ICounterpartyCheckServiceDependencies) {
        this.now = deps.now ?? (() => Date.now());
        this.reports = new ExpiringCache<ICounterpartyCheckResult>({
            ttlMs: COUNTERPARTY_REPORT_TTL_MS,
            maxEntries: COUNTERPARTY_REPORT_CACHE_SIZE,
            now: this.now
        });
        this.accountReads = new ExpiringCache<IAccountRead>({
            ttlMs: COUNTERPARTY_ACCOUNT_TTL_MS,
            maxEntries: COUNTERPARTY_ACCOUNT_CACHE_SIZE,
            now: this.now
        });
    }

    /**
     * Investigate one address, reusing a report from the last five minutes.
     *
     * A report is kept under the address, the direction, and the tier, because
     * the direction changes the grading and the tier decides which signals
     * run. The visitor is not part of the key. A report says nothing about who
     * asked for it, so a signed-in visitor can be given the report another
     * signed-in visitor's check produced, and no read is charged to them.
     *
     * Only a report in which every read succeeded in full is kept; see
     * {@link isReusable}. A report built from a reused
     * account record is kept only until that record is five minutes old.
     * `checkedAt` stays the time the check ran, so the page shows a reused
     * report's real age. A report is also not kept when the settings were
     * saved while the check was running, because the check graded it under
     * the settings it read before its reads began.
     *
     * @param request - The address, direction, and visitor.
     * @returns Every signal in the order that matters for the direction, and the verdict.
     */
    async check(request: ICounterpartyCheckRequest): Promise<ICounterpartyCheckResult> {
        const key = `${request.address}:${request.direction}:${request.userId === null ? 'reduced' : 'full'}`;
        let report = this.reports.get(key);
        if (report === undefined) {
            const revision = this.settingsRevision;
            const computed = await this.compute(request);
            report = computed.report;
            const reuseMs = computed.accountReadAt + COUNTERPARTY_REPORT_TTL_MS - this.now();
            if (reuseMs > 0 && revision === this.settingsRevision && this.isReusable(report)) {
                this.reports.set(key, report, reuseMs);
            }
        }
        return report;
    }

    /**
     * Run every read of one check and grade it.
     *
     * The account record, TronScan, and the chain reads run at the same time.
     * The lookalike read waits for the contacts, since it searches them, and
     * the tag lookup waits for everything, so the target, its contacts, and
     * the traced addresses are tagged in one query.
     *
     * @param request - The address, direction, and visitor.
     * @returns The report, and when the account record behind it was read.
     */
    private async compute(request: ICounterpartyCheckRequest): Promise<IComputedReport> {
        const { address, direction, userId } = request;
        const signedIn = userId !== null;
        const settings = await this.deps.settings.get();
        const trace = direction === 'send' ? 'forward' : 'backward';

        const [account, tronScan, chain] = await Promise.all([
            this.readAccount(address),
            userId !== null ? this.readTronScan(address, settings) : Promise.resolve(null),
            userId !== null ? this.readChain({ address, quotaKey: userId }, trace) : Promise.resolve(null)
        ]);
        const facts = account.facts;

        const tags = await this.deps.tags.getActiveTags([
            address,
            ...(chain?.contacts.status === 'ok' ? chain.contacts.data.contacts.map(contact => contact.address) : []),
            ...(chain?.flow.status === 'ok' ? chain.flow.data.nodes.map(node => node.address) : [])
        ]);

        const grader = this.deps.grader;
        const signals: CounterpartySignal[] = [
            grader.riskTags(tags === null ? null : tags[address] ?? []),
            grader.account(facts, direction, this.now())
        ];
        if (chain && tronScan) {
            signals.push(
                grader.control(address, facts),
                grader.tronScan(tronScan),
                grader.directExposure(chain.contacts, tags),
                grader.flowExposure(chain.flow, tags, trace),
                grader.impersonation(chain.contacts, chain.lookalikes),
                grader.permissionChanges(chain.permissions)
            );
        } else {
            signals.push(...(['control', 'tronscan', 'direct-exposure', 'flow-exposure', 'impersonation', 'permission-changes'] as const)
                .map(id => grader.signInRequired(id)));
        }

        const order = COUNTERPARTY_SIGNAL_ORDER[direction];
        signals.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));

        return {
            report: {
                address,
                direction,
                checkedAt: new Date(this.now()).toISOString(),
                verdict: grader.verdict(signals),
                signals,
                signedIn,
                chainRetentionDays: this.deps.chain.retentionDays
            },
            accountReadAt: account.readAt
        };
    }

    /**
     * Decide whether a report may be given to later visitors.
     *
     * A signal that did not run blocks reuse unless its reason is settled.
     * The flow trace needs one test of its own, because a read limit that
     * stops it after it has already found a flagged address still leaves a
     * graded `check` signal rather than a `not-checked` one. That report is
     * not kept: the limit may have been the first visitor's own used-up
     * quota or a busy moment, and the reader reports only that the trace
     * stopped, not which limit stopped it, so a later check may reach the
     * hops this one never read and find flagged addresses it missed. The
     * visitor whose check was cut short still sees everything it found.
     * A trace that finished is kept even though it follows only the largest
     * flows, since a second check would follow the same ones.
     *
     * @param report - The report a check just produced.
     * @returns True when every signal ran in full or was withheld for a settled reason.
     */
    private isReusable(report: ICounterpartyCheckResult): boolean {
        return report.signals.every(signal => (signal.level === 'not-checked'
            ? signal.notCheckedReason !== undefined && SETTLED_NOT_CHECKED_REASONS.has(signal.notCheckedReason)
            : signal.id !== 'flow-exposure' || signal.detail?.complete !== false));
    }

    /**
     * Report the settings and the TronScan vendor state for the admin page.
     *
     * @returns The settings and whether the vendor is on and has a key.
     */
    async getAdminStatus(): Promise<ICounterpartyCheckAdminStatus> {
        const [settings, vendor] = await Promise.all([this.deps.settings.get(), this.deps.security.getStatus()]);
        return { settings, tronScanVendorEnabled: vendor.vendorEnabled, tronScanKeyConfigured: vendor.keyConfigured };
    }

    /**
     * Save a settings change and report the resulting admin status.
     *
     * Every stored report is dropped, because it was graded under the old
     * settings. The TronScan switch then applies to the next check, not five
     * minutes later. The account records are kept, since no setting changes them.
     * The revision counter moves as well, so a check that is already running
     * does not store its report when it finishes.
     *
     * @param patch - The validated fields to change.
     * @returns The admin status after the change.
     */
    async updateSettings(patch: Partial<ICounterpartyCheckSettings>): Promise<ICounterpartyCheckAdminStatus> {
        await this.deps.settings.update(patch);
        this.settingsRevision += 1;
        this.reports.clear();
        return this.getAdminStatus();
    }

    /**
     * Read the account record, reusing one that was read in the last five minutes.
     *
     * Only a record that was read is kept. A failed lookup is never cached,
     * because a TronGrid outage would then be served to every later visitor
     * as `not-checked` for five minutes after TronGrid came back. A record
     * for an address that was never activated is a successful read and is
     * kept like any other. An unexpected throw is treated like a failed lookup.
     *
     * @param address - The checked address.
     * @returns The record, null inside it when the lookup failed, and when it was read.
     */
    private async readAccount(address: string): Promise<IAccountRead> {
        let read = this.accountReads.get(address);
        if (read === undefined) {
            let facts: ICounterpartyAccountFacts | null = null;
            try {
                facts = await this.deps.accounts.getAccountFacts(address);
            } catch (error) {
                this.deps.logger.warn({ error }, 'Counterparty check could not read the account record');
            }
            read = { facts, readAt: this.now() };
            if (facts !== null) {
                this.accountReads.set(address, read);
            }
        }
        return read;
    }

    /**
     * Ask TronScan, unless the check's own setting has switched it off.
     *
     * @param address - The checked address.
     * @param settings - The check's settings, read once per check.
     * @returns What TronScan said, or why it was not asked.
     */
    private async readTronScan(address: string, settings: ICounterpartyCheckSettings): Promise<CounterpartyTronScanOutcome> {
        let outcome: CounterpartyTronScanOutcome = { status: 'switched-off' };
        if (settings.tronScanEnabled) {
            try {
                outcome = await this.deps.security.getAccountSecurity(address);
            } catch (error) {
                this.deps.logger.warn({ error }, 'Counterparty check could not reach TronScan');
                outcome = { status: 'failed' };
            }
        }
        return outcome;
    }

    /**
     * Run the chain reads, four at a time at most, which is what the check's
     * ClickHouse account allows: contacts, both flow traces, and permissions
     * together, then the lookalike search over the contacts.
     *
     * @param query - The address and the visitor's quota key.
     * @param trace - Which way to trace value: where it goes for a send, where it came from for a receive.
     * @returns Each read, or its failure.
     */
    private async readChain(query: ICounterpartyChainQuery, trace: 'forward' | 'backward'): Promise<IChainReads> {
        const chain = this.deps.chain;
        const [contacts, flow, permissions] = await Promise.all([
            this.guard(() => chain.contacts(query), 'contacts'),
            this.guard(() => chain.flow(query, trace), 'flow'),
            this.guard(() => chain.permissionChanges(query), 'permission changes')
        ]);
        const lookalikes = contacts.status === 'ok'
            ? await this.guard(() => chain.lookalikes(query, contacts.data.contacts.map(contact => contact.address)), 'lookalikes')
            : null;
        return { contacts, flow, lookalikes, permissions };
    }

    /**
     * Turn a read that threw, rather than returning its failure, into a failed read.
     *
     * The chain reader reports ordinary failures in its return value; a throw
     * means something unexpected, such as a missing service, and is logged so
     * the cause is not lost behind a `not-checked` badge.
     *
     * @param read - The read to run.
     * @param name - The read's name, for the log.
     * @returns The read's result, or a `failed` error.
     */
    private async guard<T>(read: () => Promise<CounterpartyChainRead<T>>, name: string): Promise<CounterpartyChainRead<T>> {
        let result: CounterpartyChainRead<T>;
        try {
            result = await read();
        } catch (error) {
            this.deps.logger.error({ error, read: name }, 'Counterparty check chain read threw');
            result = { status: 'error', reason: 'failed' };
        }
        return result;
    }
}
