/**
 * @fileoverview The words the counterparty check shows for each signal.
 *
 * The backend sends graded signals with ids and reasons, never text, so the
 * page can translate every sentence. This file maps each id, level, and
 * not-checked reason to a title and one plain sentence. Keeping the copy out
 * of the result component lets the component deal only with layout, and puts
 * every visitor-facing sentence of the check in one place.
 *
 * Every string goes through `t(key, english)` with a literal key, so the
 * translation tooling can find each one.
 */

import type {
    CounterpartyDirection,
    CounterpartyNotCheckedReason,
    CounterpartySignal,
    CounterpartySignalLevel,
    ITranslator
} from '@/types';

/** The translate function, taken from `useTranslation()` by the caller. */
type Translate = ITranslator['t'];

/** A signal's heading and the one sentence that explains its result. */
export interface ICounterpartySignalCopy {
    /** Short heading naming what the signal looks at. */
    title: string;
    /** One sentence saying what the signal found, or why it did not run. */
    summary: string;
}

/**
 * Name the badge for a level, so the four levels read the same in the
 * verdict and in every signal row.
 *
 * @param level - The graded level.
 * @param t - The translate function.
 * @returns The badge label.
 */
export function describeLevel(level: CounterpartySignalLevel, t: Translate): string {
    const labels: Record<CounterpartySignalLevel, string> = {
        stop: t('tools.counterpartyCheck.level.stop', 'Stop'),
        check: t('tools.counterpartyCheck.level.check', 'Check'),
        clear: t('tools.counterpartyCheck.level.clear', 'Clear'),
        'not-checked': t('tools.counterpartyCheck.level.notChecked', 'Not checked')
    };
    return labels[level];
}

/**
 * Explain why a signal did not run.
 *
 * Each reason asks the visitor to do something different, such as sign in,
 * wait an hour, or nothing at all, so each gets its own sentence rather than
 * a generic failure message.
 *
 * @param reason - The reason the backend gave.
 * @param t - The translate function.
 * @returns The sentence to show in place of a result.
 */
export function describeNotChecked(reason: CounterpartyNotCheckedReason, t: Translate): string {
    const sentences: Record<CounterpartyNotCheckedReason, string> = {
        'sign-in': t('tools.counterpartyCheck.notChecked.signIn', 'Sign in to run this check. It reads chain data, which needs an account.'),
        disabled: t('tools.counterpartyCheck.notChecked.disabled', 'An administrator has switched this check off.'),
        'not-configured': t('tools.counterpartyCheck.notChecked.notConfigured', 'This check is not set up on this site.'),
        unavailable: t('tools.counterpartyCheck.notChecked.unavailable', 'The data source could not be reached. Try again later.'),
        quota: t('tools.counterpartyCheck.notChecked.quota', 'You have used your hourly allowance of chain reads. Try again later.'),
        busy: t('tools.counterpartyCheck.notChecked.busy', 'Too many checks are running right now. Try again in a minute.'),
        'too-large': t('tools.counterpartyCheck.notChecked.tooLarge', 'This address is too busy to read in the time allowed.'),
        'incomplete-history': t('tools.counterpartyCheck.notChecked.incompleteHistory', 'Our copy of the chain holds no data for the period this check needs, so an empty result would say nothing about this address.'),
        failed: t('tools.counterpartyCheck.notChecked.failed', 'This check failed.'),
        'not-applicable': t('tools.counterpartyCheck.notChecked.notApplicable', 'This check does not apply to this address.')
    };
    return sentences[reason];
}

/**
 * Name what a signal looks at.
 *
 * The fund trace runs forward before a send and backward before a receive,
 * so its heading follows the direction.
 *
 * @param signal - The signal to name.
 * @param direction - Whether the visitor is sending or receiving.
 * @param t - The translate function.
 * @returns The heading.
 */
function describeTitle(signal: CounterpartySignal, direction: CounterpartyDirection, t: Translate): string {
    let title: string;
    switch (signal.id) {
        case 'risk-tags':
            title = t('tools.counterpartyCheck.title.riskTags', 'Warning tags');
            break;
        case 'account':
            title = t('tools.counterpartyCheck.title.account', 'Account status');
            break;
        case 'control':
            title = t('tools.counterpartyCheck.title.control', 'Who controls the account');
            break;
        case 'tronscan':
            title = t('tools.counterpartyCheck.title.tronscan', 'TronScan flags');
            break;
        case 'direct-exposure':
            title = t('tools.counterpartyCheck.title.directExposure', 'Direct dealings with flagged addresses');
            break;
        case 'flow-exposure':
            title = direction === 'send'
                ? t('tools.counterpartyCheck.title.flowForward', 'Where its money goes')
                : t('tools.counterpartyCheck.title.flowBackward', 'Where its money came from');
            break;
        case 'impersonation':
            title = t('tools.counterpartyCheck.title.impersonation', 'Lookalike address');
            break;
        case 'permission-changes':
            title = t('tools.counterpartyCheck.title.permissionChanges', 'Recent permission changes');
            break;
    }
    return title;
}

/**
 * Say what a signal that ran found.
 *
 * Only called for a signal that ran; a `not-checked` signal uses
 * {@link describeNotChecked} instead.
 *
 * @param signal - The graded signal.
 * @param direction - Whether the visitor is sending or receiving.
 * @param t - The translate function.
 * @returns The sentence.
 */
function describeFinding(signal: CounterpartySignal, direction: CounterpartyDirection, t: Translate): string {
    let summary = '';
    switch (signal.id) {
        case 'risk-tags': {
            const warnings = signal.detail?.warnings ?? [];
            summary = warnings.length > 0
                ? t('tools.counterpartyCheck.riskTags.stop', 'This address carries a warning: {labels}.', { labels: warnings.map(w => w.label).join('; ') })
                : t('tools.counterpartyCheck.riskTags.clear', 'This address carries no warning tags.');
            break;
        }
        case 'account': {
            const detail = signal.detail;
            if (detail?.state === 'not-activated') {
                summary = t('tools.counterpartyCheck.account.notActivated', 'This address has never been activated, so nothing has ever been sent to it. Make sure you copied it correctly.');
            } else if (detail?.state === 'contract') {
                summary = direction === 'send'
                    ? t('tools.counterpartyCheck.account.contractSend', 'This is a smart contract, not a wallet. Money sent straight to a contract can be lost unless the contract is built to accept it.')
                    : t('tools.counterpartyCheck.account.contractReceive', 'This is a smart contract. Receiving money from a contract is normal.');
            } else if (signal.level === 'check') {
                // Only a wallet under a week old is graded `check`, so the
                // sentence names the threshold rather than a count of days
                // that may be 0 or 1.
                summary = t('tools.counterpartyCheck.account.new', 'This wallet was created less than a week ago. Scam wallets are often only days old.');
            } else if (detail?.ageDays !== undefined) {
                summary = t('tools.counterpartyCheck.account.established', 'An activated wallet, created {days} days ago.', { days: detail.ageDays });
            } else {
                summary = t('tools.counterpartyCheck.account.activated', 'An activated wallet.');
            }
            break;
        }
        case 'control': {
            const ownerControl = signal.detail?.ownerControl;
            if (ownerControl === 'owner-control-transferred') {
                summary = t('tools.counterpartyCheck.control.transferred', 'The wallet\'s own key no longer controls it. Another key holds full control, which is how a taken-over wallet looks.');
            } else if (ownerControl === 'shared-owner-control') {
                summary = t('tools.counterpartyCheck.control.shared', 'The wallet\'s own key shares control with other keys, as in a multi-signature wallet.');
            } else {
                summary = t('tools.counterpartyCheck.control.self', 'The wallet\'s own key controls it.');
            }
            break;
        }
        case 'tronscan': {
            const detail = signal.detail;
            const flags: string[] = [];
            if (detail?.blacklisted) flags.push(t('tools.counterpartyCheck.tronscan.blacklisted', 'on a blacklist'));
            if (detail?.fraudTransactions) flags.push(t('tools.counterpartyCheck.tronscan.fraudTransactions', 'linked to fraudulent transactions'));
            if (detail?.fraudTokenCreator) flags.push(t('tools.counterpartyCheck.tronscan.fraudTokenCreator', 'the creator of a fraudulent token'));
            if (detail?.spamMemos) flags.push(t('tools.counterpartyCheck.tronscan.spamMemos', 'a sender of spam memos'));
            summary = flags.length > 0
                ? t('tools.counterpartyCheck.tronscan.flagged', 'TronScan reports that this address is {flags}.', { flags: flags.join(', ') })
                : t('tools.counterpartyCheck.tronscan.clear', 'TronScan reports no flags on this address.');
            break;
        }
        case 'direct-exposure': {
            const detail = signal.detail;
            const days = detail?.windowDays ?? 0;
            if (signal.level === 'stop') {
                summary = t('tools.counterpartyCheck.direct.stop', 'This address received money from a flagged address in the last {days} days. The money it holds may be frozen or traced.', { days });
            } else if (signal.level === 'check') {
                summary = t('tools.counterpartyCheck.direct.check', 'This address sent money to a flagged address in the last {days} days.', { days });
            } else if ((detail?.flagged.length ?? 0) > 0) {
                summary = t('tools.counterpartyCheck.direct.dust', 'Flagged addresses sent it only worthless transfers, which they send to strangers in bulk. No money moved, so this is not a concern.');
            } else if ((detail?.checked ?? 0) === 0) {
                summary = t('tools.counterpartyCheck.direct.none', 'It has dealt with no other address in the last {days} days.', { days });
            } else {
                summary = t('tools.counterpartyCheck.direct.clear', 'None of its most active counterparties in the last {days} days is flagged (counterparties checked: {checked}).', { checked: detail?.checked ?? 0, days });
            }
            break;
        }
        case 'flow-exposure': {
            const detail = signal.detail;
            const hours = detail?.windowHours ?? 0;
            const count = detail?.flagged.length ?? 0;
            if (count > 0) {
                summary = detail?.trace === 'forward'
                    ? t('tools.counterpartyCheck.flow.forwardHit', 'Money sent from this address reached a flagged address within two hops in the last {hours} hours (flagged addresses: {count}). Two hops away is a lead, not proof.', { count, hours })
                    : t('tools.counterpartyCheck.flow.backwardHit', 'Money reached this address from a flagged address within two hops in the last {hours} hours (flagged addresses: {count}). Two hops away is a lead, not proof.', { count, hours });
            } else {
                // A new key rather than new English under the old one, so a
                // stored translation of the stronger claim is not kept.
                summary = t('tools.counterpartyCheck.flow.clearLargest', 'No flagged address on the largest money flows within two hops in the last {hours} hours. The trace follows only the five biggest transfers at each step, so a flagged address on a smaller one would not appear here.', { hours });
            }
            break;
        }
        case 'impersonation': {
            const matches = signal.detail?.matches ?? [];
            if (signal.level === 'stop') {
                summary = t('tools.counterpartyCheck.impersonation.stop', 'This address imitates one that its own contacts really use. This is address poisoning: copy the address from a source you trust, not from your history, and compare every character.');
            } else if (signal.level === 'check') {
                summary = t('tools.counterpartyCheck.impersonation.unproven', 'This address shares its first and last characters with another address that one of its contacts also dealt with. Neither has moved real money with that contact, so which one is genuine is unclear. Copy the address from a source you trust and compare every character.');
            } else if (matches.length > 0) {
                summary = t('tools.counterpartyCheck.impersonation.imitated', 'Another address imitates this one. That is a warning for people who pay it, not a problem with this address.');
            } else {
                summary = t('tools.counterpartyCheck.impersonation.clear', 'It does not imitate an address its contacts use.');
            }
            break;
        }
        case 'permission-changes': {
            const detail = signal.detail;
            const days = detail?.windowDays ?? 0;
            const count = detail?.updates ?? 0;
            summary = count > 0
                ? t('tools.counterpartyCheck.permissions.check', 'The wallet\'s permissions were changed in the last {days} days (changes: {count}). A change just before a payment can mean the wallet was sold or taken over.', { count, days })
                : t('tools.counterpartyCheck.permissions.clear', 'No permission changes in the last {days} days.', { days });
            break;
        }
    }
    return summary;
}

/**
 * Give a signal its heading and the sentence explaining its result.
 *
 * @param signal - The graded signal.
 * @param direction - Whether the visitor is sending or receiving.
 * @param t - The translate function from `useTranslation()`.
 * @returns The heading and sentence the result row shows.
 */
export function describeCounterpartySignal(signal: CounterpartySignal, direction: CounterpartyDirection, t: Translate): ICounterpartySignalCopy {
    const summary = signal.level === 'not-checked'
        ? describeNotChecked(signal.notCheckedReason ?? 'failed', t)
        : describeFinding(signal, direction, t);
    return { title: describeTitle(signal, direction, t), summary };
}
