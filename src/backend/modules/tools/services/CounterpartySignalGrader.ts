/**
 * @fileoverview Turns the counterparty check's raw reads into graded signals.
 *
 * Kept apart from the service that gathers the reads so every grading rule
 * can be tested with plain values. Each method grades one signal; a read that
 * failed always becomes `not-checked` with its reason, never `clear`, because
 * a person deciding whether to send money must not read a failed check as a
 * clean one.
 */

import {
    classifyOwnerControl,
    COUNTERPARTY_LOOKALIKE_CONTACT_LIMIT,
    getAddressTagWarnings,
    type CounterpartyChainRead,
    type CounterpartyDirection,
    type CounterpartyNotCheckedReason,
    type CounterpartySignal,
    type CounterpartySignalLevel,
    type ICounterpartyContactsRead,
    type ICounterpartyFlowRead,
    type ICounterpartyLookalike,
    type ICounterpartyLookalikeMatch,
    type ICounterpartyPermissionChangesDetail,
    type ICounterpartySignalOf
} from '@/types';
import type { TronScanAccountSecurityResult } from '../../providers/index.js';
import type { ICounterpartyAccountFacts } from './ICounterpartyAccountFacts.js';

/** An account younger than this many days is new enough to mention. */
export const NEW_ACCOUNT_DAYS = 7;

/** Milliseconds in a day, for the account age. */
const DAY_MS = 86_400_000;

/** Severity order used to pick the verdict; `not-checked` never counts. */
const LEVEL_RANK: Record<CounterpartySignalLevel, number> = { 'not-checked': -1, clear: 0, check: 1, stop: 2 };

/** What the TronScan lookup produced, including the outcomes that are not a reply. */
export type CounterpartyTronScanOutcome =
    | TronScanAccountSecurityResult
    | { status: 'switched-off' }
    | { status: 'failed' };

/**
 * Build a signal that did not run.
 *
 * @param id - The signal.
 * @param reason - Why it did not run, shown to the visitor.
 * @returns The `not-checked` signal.
 */
function notChecked<TId extends CounterpartySignal['id']>(id: TId, reason: CounterpartyNotCheckedReason): ICounterpartySignalOf<TId, never> {
    return { id, level: 'not-checked', notCheckedReason: reason };
}

/**
 * Grades each counterparty signal from its reads.
 */
export class CounterpartySignalGrader {
    /**
     * Report a signal a signed-out visitor does not get, so the page can
     * offer sign-in in its place rather than leave the signal out.
     *
     * @param id - The signal withheld.
     * @returns The `not-checked` signal with the `sign-in` reason.
     */
    signInRequired(id: CounterpartySignal['id']): CounterpartySignal {
        return notChecked(id, 'sign-in');
    }

    /**
     * Grade the platform's own tags on the checked address.
     *
     * @param tags - The address's active tags, or null when the tag service could not be read.
     * @returns `stop` when any tag is one the platform treats as a warning.
     */
    riskTags(tags: readonly string[] | null): CounterpartySignal {
        let signal: CounterpartySignal;
        if (tags === null) {
            signal = notChecked('risk-tags', 'unavailable');
        } else {
            const warnings = getAddressTagWarnings(tags);
            signal = { id: 'risk-tags', level: warnings.length > 0 ? 'stop' : 'clear', detail: { warnings } };
        }
        return signal;
    }

    /**
     * Grade whether the address is activated, a contract, or new.
     *
     * Sending to an address nobody has activated, or straight to a contract,
     * is how money is most often lost to a typo or a misunderstanding, so
     * both ask for a check before sending. Receiving from a contract is
     * ordinary, so it is clear. A new account asks for a check either way,
     * because scam wallets are usually days old.
     *
     * @param facts - The live account record, or null when the lookup failed.
     * @param direction - Whether the visitor is sending or receiving.
     * @param nowMs - The current time, injected so tests are stable.
     * @returns The graded signal with the account's state and age.
     */
    account(facts: ICounterpartyAccountFacts | null, direction: CounterpartyDirection, nowMs: number): CounterpartySignal {
        let signal: CounterpartySignal;
        if (facts === null) {
            signal = notChecked('account', 'unavailable');
        } else if (!facts.exists) {
            signal = { id: 'account', level: 'check', detail: { state: 'not-activated' } };
        } else {
            const ageDays = facts.createdAtMs !== undefined ? Math.max(0, Math.floor((nowMs - facts.createdAtMs) / DAY_MS)) : undefined;
            const dated = facts.createdAtMs !== undefined && ageDays !== undefined
                ? { createdAt: new Date(facts.createdAtMs).toISOString(), ageDays }
                : {};
            const isNew = ageDays !== undefined && ageDays < NEW_ACCOUNT_DAYS;
            let level: CounterpartySignalLevel;
            if (facts.contract) {
                level = direction === 'send' ? 'check' : 'clear';
            } else {
                level = isNew ? 'check' : 'clear';
            }
            signal = { id: 'account', level, detail: { state: facts.contract ? 'contract' : 'account', ...dated } };
        }
        return signal;
    }

    /**
     * Grade who controls the account through its owner permission.
     *
     * An owner permission that no longer includes the account's own key means
     * someone else holds full control, which is how a taken-over wallet looks
     * and how some scams lock a victim out, so it asks for a check. Shared
     * control is ordinary for a multi-signature wallet and is clear.
     *
     * @param address - The checked address, compared against the owner keys.
     * @param facts - The live account record, or null when the lookup failed.
     * @returns The graded signal with the permission's keys.
     */
    control(address: string, facts: ICounterpartyAccountFacts | null): CounterpartySignal {
        let signal: CounterpartySignal;
        if (facts === null) {
            signal = notChecked('control', 'unavailable');
        } else if (!facts.exists || facts.contract) {
            signal = notChecked('control', 'not-applicable');
        } else {
            // An account that never changed its permissions may come back with
            // none recorded; that is the default of its own key alone.
            const owner = facts.owner ?? { threshold: '1', keys: [{ address, weight: '1' }] };
            const ownerControl = classifyOwnerControl(address, owner);
            if (ownerControl === 'unknown') {
                signal = notChecked('control', 'failed');
            } else {
                signal = {
                    id: 'control',
                    level: ownerControl === 'owner-control-transferred' ? 'check' : 'clear',
                    detail: { ownerControl, threshold: owner.threshold, keys: owner.keys }
                };
            }
        }
        return signal;
    }

    /**
     * Grade TronScan's flags on the account.
     *
     * Blacklisting, recorded fraud, and fraud token creation each stop the
     * transfer; memo spam only asks for a check, since it is a nuisance rather
     * than theft.
     *
     * @param outcome - What the lookup produced, or which setting stopped it.
     * @returns The graded signal, or `not-checked` naming the setting to change.
     */
    tronScan(outcome: CounterpartyTronScanOutcome): CounterpartySignal {
        let signal: CounterpartySignal;
        if (outcome.status === 'ok') {
            const security = outcome.security;
            let level: CounterpartySignalLevel = 'clear';
            if (security.blacklisted || security.fraudTransactions || security.fraudTokenCreator) {
                level = 'stop';
            } else if (security.spamMemos) {
                level = 'check';
            }
            signal = { id: 'tronscan', level, detail: { ...security } };
        } else if (outcome.status === 'not-configured') {
            signal = notChecked('tronscan', 'not-configured');
        } else if (outcome.status === 'failed') {
            signal = notChecked('tronscan', 'unavailable');
        } else {
            signal = notChecked('tronscan', 'disabled');
        }
        return signal;
    }

    /**
     * Grade the address's own transfers with flagged addresses.
     *
     * Value received from a flagged address stops the transfer: the money the
     * address holds may be tainted. Value only sent to flagged addresses asks
     * for a check. Contact that never carried value is listed but does not
     * raise the level, because flagged addresses send worthless transfers to
     * thousands of strangers, and those strangers did nothing.
     *
     * @param read - The address's counterparties, or why they could not be read.
     * @param tags - Active tags by address, or null when the tag service could not be read.
     * @returns The graded signal with each flagged contact.
     */
    directExposure(read: CounterpartyChainRead<ICounterpartyContactsRead>, tags: Record<string, string[]> | null): CounterpartySignal {
        let signal: CounterpartySignal;
        if (read.status === 'error') {
            signal = notChecked('direct-exposure', read.reason);
        } else if (tags === null) {
            signal = notChecked('direct-exposure', 'unavailable');
        } else {
            const flagged = read.data.contacts
                .map(contact => ({ ...contact, warnings: getAddressTagWarnings(tags[contact.address] ?? []) }))
                .filter(contact => contact.warnings.length > 0);
            let level: CounterpartySignalLevel = 'clear';
            if (flagged.some(contact => contact.valueReceived > 0)) {
                level = 'stop';
            } else if (flagged.some(contact => contact.valueSent > 0)) {
                level = 'check';
            }
            signal = {
                id: 'direct-exposure',
                level,
                detail: { flagged, checked: read.data.contacts.length, total: read.data.total, windowDays: read.data.windowDays }
            };
        }
        return signal;
    }

    /**
     * Grade flagged addresses within two hops of the address.
     *
     * Two hops away is a lead, not proof, so a hit asks for a check rather
     * than stopping. A trace a read limit cut short with no hits is reported
     * as not checked, because the hops it did not read may hold one. `clear`
     * means no hit on the largest money flows, which is all the trace follows,
     * and is not a statement about every path out of the address.
     *
     * @param read - The traced addresses, or why the trace failed.
     * @param tags - Active tags by address, or null when the tag service could not be read.
     * @param trace - Which way the trace ran, shown to the visitor.
     * @returns The graded signal with each flagged address reached.
     */
    flowExposure(read: CounterpartyChainRead<ICounterpartyFlowRead>, tags: Record<string, string[]> | null, trace: 'forward' | 'backward'): CounterpartySignal {
        let signal: CounterpartySignal;
        if (read.status === 'error') {
            signal = notChecked('flow-exposure', read.reason);
        } else if (tags === null) {
            signal = notChecked('flow-exposure', 'unavailable');
        } else {
            const flagged = read.data.nodes
                .map(node => ({ ...node, warnings: getAddressTagWarnings(tags[node.address] ?? []) }))
                .filter(node => node.warnings.length > 0);
            if (flagged.length === 0 && !read.data.complete) {
                signal = notChecked('flow-exposure', 'too-large');
            } else {
                signal = {
                    id: 'flow-exposure',
                    level: flagged.length > 0 ? 'check' : 'clear',
                    detail: { trace, flagged, reached: read.data.nodes.length, windowHours: read.data.windowHours, complete: read.data.complete }
                };
            }
        }
        return signal;
    }

    /**
     * Grade whether the address looks like one of its contacts' real counterparties.
     *
     * Address poisoning works by sending a worthless transfer from an address
     * that shares the first and last characters of one a victim really uses,
     * hoping the victim copies it from their history. The role needs evidence
     * from both sides. When the checked address moved value with the contact,
     * it is the address being imitated, which is a warning for the contact
     * rather than for this check. When it moved none but a lookalike did, it
     * is the imitator and the transfer stops. When neither moved value, both
     * have only exchanged spam with the contact, so which is genuine is
     * unproven and the signal asks for a check. Value counts only TRX and
     * USDT, so a real wallet whose business with the contact was in another
     * token would otherwise be called the imitator of its own copy.
     *
     * @param contacts - The address's counterparties, or why they could not be read.
     * @param read - The lookalike matches, or why they could not be read; null when contacts failed.
     * @returns The graded signal with each match and the address's role in it.
     */
    impersonation(contacts: CounterpartyChainRead<ICounterpartyContactsRead>, read: CounterpartyChainRead<ICounterpartyLookalikeMatch[]> | null): CounterpartySignal {
        let signal: CounterpartySignal;
        if (contacts.status === 'error') {
            signal = notChecked('impersonation', contacts.reason);
        } else if (read === null) {
            signal = notChecked('impersonation', 'failed');
        } else if (read.status === 'error') {
            signal = notChecked('impersonation', read.reason);
        } else {
            const byAddress = new Map(contacts.data.contacts.map(contact => [contact.address, contact]));
            const matches: ICounterpartyLookalike[] = read.data.map((match) => {
                const contact = byAddress.get(match.contact);
                const movedValue = (contact?.valueSent ?? 0) + (contact?.valueReceived ?? 0) > 0;
                let role: ICounterpartyLookalike['role'] = 'unproven';
                if (movedValue) {
                    role = 'imitated';
                } else if (match.valueLookalikes.length > 0) {
                    role = 'imitator';
                }
                return { ...match, role };
            });
            let level: CounterpartySignalLevel = 'clear';
            if (matches.some(match => match.role === 'imitator')) {
                level = 'stop';
            } else if (matches.some(match => match.role === 'unproven')) {
                level = 'check';
            }
            signal = {
                id: 'impersonation',
                level,
                detail: { matches, checked: Math.min(contacts.data.contacts.length, COUNTERPARTY_LOOKALIKE_CONTACT_LIMIT) }
            };
        }
        return signal;
    }

    /**
     * Grade recent changes to the account's permissions.
     *
     * A permission change shortly before a transfer is how a seller hands a
     * wallet to a buyer or a thief locks the owner out, so any change asks for a check.
     *
     * @param read - The change summary, or why it could not be read.
     * @returns The graded signal with the count and the newest change.
     */
    permissionChanges(read: CounterpartyChainRead<ICounterpartyPermissionChangesDetail>): CounterpartySignal {
        let signal: CounterpartySignal;
        if (read.status === 'error') {
            signal = notChecked('permission-changes', read.reason);
        } else {
            signal = { id: 'permission-changes', level: read.data.updates > 0 ? 'check' : 'clear', detail: read.data };
        }
        return signal;
    }

    /**
     * Pick the overall verdict from the signals that ran.
     *
     * @param signals - Every signal, including those that did not run.
     * @returns The worst level among the signals that ran, or `not-checked`
     *          when none ran, so an empty check never reads as clear.
     */
    verdict(signals: readonly CounterpartySignal[]): CounterpartySignalLevel {
        let worst: CounterpartySignalLevel = 'not-checked';
        for (const signal of signals) {
            if (LEVEL_RANK[signal.level] > LEVEL_RANK[worst]) {
                worst = signal.level;
            }
        }
        return worst;
    }
}
