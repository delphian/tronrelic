/**
 * @fileoverview The counterparty check's result: the verdict, then one row per signal.
 *
 * A visitor reads this while deciding whether to send or accept money, so
 * the verdict comes first in one line, and each signal below says what it
 * looked at, how it graded, and why, in that order. The backend has already
 * sorted the signals so the ones that matter most for the chosen direction
 * come first. A signal that did not run says why, and never reads as clear,
 * because a failed check is not a clean one.
 *
 * A signed-out visitor gets the reduced check. The signals withheld from
 * them are still listed, each saying it needs an account, with one sign-in
 * button above the list rather than one per row.
 */
'use client';

import type { ReactNode } from 'react';
import { ShieldAlert, ShieldCheck, ShieldQuestion, ShieldX, LogIn } from 'lucide-react';
import type {
    CounterpartyDirection,
    CounterpartySignal,
    CounterpartySignalLevel,
    ICounterpartyCheckResult
} from '@/types';
import { Stack } from '../../../../components/layout';
import { Badge, type BadgeTone } from '../../../../components/ui/Badge';
import { Button } from '../../../../components/ui/Button';
import { ClientTime } from '../../../../components/ui/ClientTime';
import { TronAddress } from '../../../../components/ui/TronAddress';
import { useTranslation } from '../../../localization/hooks/useTranslation';
import { useSignInDialog } from '../../../user/hooks/useSignInDialog';
import { describeCounterpartySignal, describeLevel } from './describeCounterpartySignal';
import styles from './CounterpartyCheck.module.scss';

/** Badge colour for each level, shared by the verdict and the signal rows. */
const LEVEL_TONE: Record<CounterpartySignalLevel, BadgeTone> = {
    stop: 'danger',
    check: 'warning',
    clear: 'success',
    'not-checked': 'neutral'
};

/** Props for {@link CounterpartyCheckReport}. */
interface ICounterpartyCheckReportProps {
    /** The result the check endpoint returned. */
    result: ICounterpartyCheckResult;
}

/** Props for {@link SignalDetail}. */
interface ISignalDetailProps {
    /** The signal whose supporting evidence to list. */
    signal: CounterpartySignal;
}

/**
 * List the addresses and dates behind a signal's sentence, so a visitor can
 * open each flagged address and judge the evidence themselves rather than
 * take the grade on trust.
 *
 * @param props - Component props.
 * @param props.signal - The signal to list evidence for.
 * @returns The evidence list, or nothing when the signal has none to show.
 */
function SignalDetail({ signal }: ISignalDetailProps) {
    const { t } = useTranslation();
    let content: ReactNode = null;

    if (signal.id === 'direct-exposure' && signal.detail && signal.detail.flagged.length > 0) {
        content = (
            <ul className={styles.detail_list}>
                {signal.detail.flagged.map(contact => (
                    <li key={contact.address} className={styles.detail_item}>
                        <TronAddress address={contact.address} />
                        <span className={styles.detail_note}>
                            {contact.warnings.map(w => w.label).join('; ')}
                            {' · '}
                            {/* Value counts, not all transfers, so the line
                                matches the grade, which ignores dust. */}
                            {contact.valueSent + contact.valueReceived > 0
                                ? t('tools.counterpartyCheck.detail.contactPayments', 'payments of 1 TRX or 1 USDT or more: {received} received, {sent} sent', { received: contact.valueReceived, sent: contact.valueSent })
                                : t('tools.counterpartyCheck.detail.contactDust', 'worthless transfers only')}
                        </span>
                    </li>
                ))}
            </ul>
        );
    } else if (signal.id === 'flow-exposure' && signal.detail && signal.detail.flagged.length > 0) {
        content = (
            <ul className={styles.detail_list}>
                {signal.detail.flagged.map(hit => (
                    <li key={`${hit.address}-${hit.asset}`} className={styles.detail_item}>
                        <TronAddress address={hit.address} />
                        <span className={styles.detail_note}>
                            {hit.warnings.map(w => w.label).join('; ')}
                            {' · '}
                            {t('tools.counterpartyCheck.detail.flowHop', '{hops} hops, {asset}', { hops: hit.hops, asset: hit.asset.toUpperCase() })}
                        </span>
                    </li>
                ))}
            </ul>
        );
    } else if (signal.id === 'impersonation' && signal.detail && signal.detail.matches.length > 0) {
        content = (
            <ul className={styles.detail_list}>
                {signal.detail.matches.map(match => (
                    <li key={match.contact} className={styles.detail_item}>
                        <span className={styles.detail_note}>
                            {match.role === 'imitator' && t('tools.counterpartyCheck.detail.realAddress', 'Real address used by the same contact:')}
                            {match.role === 'imitated' && t('tools.counterpartyCheck.detail.imitator', 'Lookalike sent to the same contact:')}
                            {match.role === 'unproven' && t('tools.counterpartyCheck.detail.unproven', 'Lookalike the same contact also dealt with:')}
                        </span>
                        {/* For an imitator, only the lookalikes that moved real
                            money are evidence of the address being copied. */}
                        {(match.role === 'imitator' ? match.valueLookalikes : match.lookalikes)
                            .map(lookalike => <TronAddress key={lookalike} address={lookalike} />)}
                        <span className={styles.detail_note}>{t('tools.counterpartyCheck.detail.sharedContact', 'Contact:')}</span>
                        <TronAddress address={match.contact} />
                    </li>
                ))}
            </ul>
        );
    } else if (signal.id === 'control' && signal.detail && signal.detail.ownerControl !== 'self-controlled') {
        content = (
            <ul className={styles.detail_list}>
                <li className={styles.detail_item}>
                    <span className={styles.detail_note}>
                        {t('tools.counterpartyCheck.detail.threshold', 'Owner keys (signatures needed: {threshold}):', { threshold: signal.detail.threshold })}
                    </span>
                </li>
                {signal.detail.keys.map((key, index) => (
                    <li key={key.address ?? `unreadable-${index}`} className={styles.detail_item}>
                        {key.address
                            ? <TronAddress address={key.address} />
                            : <span className={styles.detail_note}>{t('tools.counterpartyCheck.detail.unreadableKey', 'Unreadable key')}</span>}
                        <span className={styles.detail_note}>{t('tools.counterpartyCheck.detail.weight', 'weight {weight}', { weight: key.weight })}</span>
                    </li>
                ))}
            </ul>
        );
    } else if (signal.id === 'permission-changes' && signal.detail?.lastChangeAt) {
        content = (
            <p className={styles.detail_note}>
                {t('tools.counterpartyCheck.detail.lastChange', 'Most recent change:')}{' '}
                <ClientTime date={signal.detail.lastChangeAt} format="short" />
            </p>
        );
    }

    return <>{content}</>;
}

/**
 * Write the verdict line for the overall level and the visitor's direction.
 *
 * A clear verdict says how many checks it rests on when some did not run,
 * because "no problems found" over a reduced check would read as a full
 * all-clear to someone about to send money.
 *
 * @param level - The overall verdict.
 * @param direction - Whether the visitor is sending or receiving.
 * @param ran - How many signals ran.
 * @param total - How many signals the check has.
 * @param t - The translate function.
 * @returns The heading and the sentence under it.
 */
function describeVerdict(
    level: CounterpartySignalLevel,
    direction: CounterpartyDirection,
    ran: number,
    total: number,
    t: ReturnType<typeof useTranslation>['t']
): { heading: string; body: string } {
    let verdict: { heading: string; body: string };
    if (level === 'stop') {
        verdict = {
            heading: direction === 'send'
                ? t('tools.counterpartyCheck.verdict.stopSend', 'Do not send to this address')
                : t('tools.counterpartyCheck.verdict.stopReceive', 'Do not accept money from this address'),
            body: t('tools.counterpartyCheck.verdict.stopBody', 'At least one check found a serious problem. Read the details below.')
        };
    } else if (level === 'check') {
        verdict = {
            heading: direction === 'send'
                ? t('tools.counterpartyCheck.verdict.checkSend', 'Check before you send')
                : t('tools.counterpartyCheck.verdict.checkReceive', 'Check before you accept money'),
            body: t('tools.counterpartyCheck.verdict.checkBody', 'Something below needs a closer look.')
        };
    } else if (level === 'clear' && ran < total) {
        verdict = {
            heading: t('tools.counterpartyCheck.verdict.clearPartial', 'No problems in the checks that ran'),
            body: t('tools.counterpartyCheck.verdict.clearPartialBody', '{ran} of {total} checks ran and came back clear. The others did not run, so this is not a full all-clear.', { ran, total })
        };
    } else if (level === 'clear') {
        verdict = {
            heading: t('tools.counterpartyCheck.verdict.clear', 'No problems found'),
            body: t('tools.counterpartyCheck.verdict.clearBody', 'Every check came back clear. That is not a guarantee that the address is safe.')
        };
    } else {
        verdict = {
            heading: t('tools.counterpartyCheck.verdict.notChecked', 'Nothing could be checked'),
            body: t('tools.counterpartyCheck.verdict.notCheckedBody', 'No check ran, so this is not a clean result. Try again later.')
        };
    }
    return verdict;
}

/** The shield icon for each verdict, so the level reads before the words do. */
const VERDICT_ICON: Record<CounterpartySignalLevel, typeof ShieldX> = {
    stop: ShieldX,
    check: ShieldAlert,
    clear: ShieldCheck,
    'not-checked': ShieldQuestion
};

/**
 * Render the verdict and every graded signal.
 *
 * @param props - Component props.
 * @param props.result - The check result to show.
 * @returns The report.
 */
export function CounterpartyCheckReport({ result }: ICounterpartyCheckReportProps) {
    const { t } = useTranslation();
    const openSignInDialog = useSignInDialog();
    const ran = result.signals.filter(signal => signal.level !== 'not-checked').length;
    const verdict = describeVerdict(result.verdict, result.direction, ran, result.signals.length, t);
    const VerdictIcon = VERDICT_ICON[result.verdict];
    const withheld = result.signals.filter(signal => signal.notCheckedReason === 'sign-in').length;

    return (
        <Stack gap="md">
            <div className={`${styles.verdict} ${styles[`verdict--${result.verdict}`]}`} role="status">
                <VerdictIcon size={24} className={styles.verdict_icon} aria-hidden="true" />
                <div className={styles.verdict_text}>
                    <p className={styles.verdict_heading}>{verdict.heading}</p>
                    <p className={styles.verdict_body}>{verdict.body}</p>
                </div>
            </div>

            {withheld > 0 && (
                <div className={styles.sign_in}>
                    <p className={styles.sign_in_text}>
                        {t(
                            'tools.counterpartyCheck.signInPrompt',
                            'Signed out, {withheld} of {total} checks did not run. Sign in to see who this address deals with, where its money goes, and whether it imitates another address.',
                            { withheld, total: result.signals.length }
                        )}
                    </p>
                    <Button
                        variant="secondary"
                        icon={<LogIn size={18} />}
                        onClick={() => openSignInDialog({
                            message: t('tools.counterpartyCheck.signInMessage', 'The full counterparty check reads chain data, which needs an account. Sign in or create one to continue.')
                        })}
                    >
                        {t('tools.counterpartyCheck.signIn', 'Sign in')}
                    </Button>
                </div>
            )}

            <ul className={styles.signals}>
                {result.signals.map(signal => {
                    const copy = describeCounterpartySignal(signal, result.direction, t);
                    return (
                        <li key={signal.id} className={styles.signal}>
                            <div className={styles.signal_header}>
                                <h3 className={styles.signal_title}>{copy.title}</h3>
                                <Badge tone={LEVEL_TONE[signal.level]} size="sm" className={styles.signal_badge}>{describeLevel(signal.level, t)}</Badge>
                            </div>
                            <p className={styles.signal_summary}>{copy.summary}</p>
                            <SignalDetail signal={signal} />
                        </li>
                    );
                })}
            </ul>

            <p className={styles.footnote}>
                {t('tools.counterpartyCheck.checkedAt', 'Checked')}{' '}
                <ClientTime date={result.checkedAt} format="short" />
                {'. '}
                {t('tools.counterpartyCheck.retention', 'Chain data covers the last {days} days.', { days: result.chainRetentionDays })}
            </p>
        </Stack>
    );
}
