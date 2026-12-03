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
 * Every read that fails becomes a `not-checked` signal with its reason. A
 * failed read never turns into `clear`, and never fails the whole check.
 */

import {
    COUNTERPARTY_SIGNAL_ORDER,
    type CounterpartyChainRead,
    type CounterpartyDirection,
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
import type { CounterpartyCheckSettingsStore } from './CounterpartyCheckSettingsStore.js';
import type { CounterpartySignalGrader, CounterpartyTronScanOutcome } from './CounterpartySignalGrader.js';
import type { ICounterpartyAccountFacts } from './ICounterpartyAccountFacts.js';
import type { ICounterpartyAccountSource } from './ICounterpartyAccountSource.js';
import type { ICounterpartySecuritySource } from './ICounterpartySecuritySource.js';
import type { ICounterpartyTagSource } from './ICounterpartyTagSource.js';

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

/**
 * Runs and grades counterparty checks, and serves the check's admin settings.
 */
export class CounterpartyCheckService {
    private readonly now: () => number;

    /**
     * @param deps - The sources, settings, grading rules, and logger.
     */
    constructor(private readonly deps: ICounterpartyCheckServiceDependencies) {
        this.now = deps.now ?? (() => Date.now());
    }

    /**
     * Investigate one address.
     *
     * The account record, TronScan, and the chain reads run at the same time.
     * The lookalike read waits for the contacts, since it searches them, and
     * the tag lookup waits for everything, so the target, its contacts, and
     * the traced addresses are tagged in one query.
     *
     * @param request - The address, direction, and visitor.
     * @returns Every signal in the order that matters for the direction, and the verdict.
     */
    async check(request: ICounterpartyCheckRequest): Promise<ICounterpartyCheckResult> {
        const { address, direction, userId } = request;
        const signedIn = userId !== null;
        const settings = await this.deps.settings.get();
        const trace = direction === 'send' ? 'forward' : 'backward';

        const [facts, tronScan, chain] = await Promise.all([
            this.readAccount(address),
            userId !== null ? this.readTronScan(address, settings) : Promise.resolve(null),
            userId !== null ? this.readChain({ address, quotaKey: userId }, trace) : Promise.resolve(null)
        ]);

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
            address,
            direction,
            checkedAt: new Date(this.now()).toISOString(),
            verdict: grader.verdict(signals),
            signals,
            signedIn,
            chainRetentionDays: this.deps.chain.retentionDays
        };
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
     * @param patch - The validated fields to change.
     * @returns The admin status after the change.
     */
    async updateSettings(patch: Partial<ICounterpartyCheckSettings>): Promise<ICounterpartyCheckAdminStatus> {
        await this.deps.settings.update(patch);
        return this.getAdminStatus();
    }

    /**
     * Read the live account record, treating an unexpected throw like a failed lookup.
     *
     * @param address - The checked address.
     * @returns The facts, or null when the lookup failed.
     */
    private async readAccount(address: string): Promise<ICounterpartyAccountFacts | null> {
        let facts: ICounterpartyAccountFacts | null = null;
        try {
            facts = await this.deps.accounts.getAccountFacts(address);
        } catch (error) {
            this.deps.logger.warn({ error }, 'Counterparty check could not read the account record');
        }
        return facts;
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
