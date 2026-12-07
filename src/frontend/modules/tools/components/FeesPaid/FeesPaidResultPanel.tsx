/**
 * @fileoverview The fees paid check's answer for one wallet.
 *
 * The panel opens with one line that answers the visitor's question, worded
 * for whichever of the four answers the server gave: the wallet burned TRX
 * for energy, its energy covered its calls, it signed no calls, or it was
 * never activated. Under that come the comparison with renting, when there is
 * one, then the figures as label-and-value rows, then the small print.
 *
 * - The figures are a list and not stat tiles, because there are up to ten of
 *   them and a list stays readable in one narrow column on a phone.
 * - Every number goes through the page's number formatter and every time
 *   through `ClientTime`, so the server HTML and the browser agree.
 * - Parts the server could not read are null, and the panel leaves them out.
 */
'use client';

import type { ReactNode } from 'react';
import { CheckCircle, Flame, Info } from 'lucide-react';
import type { FeesPaidStatus, IFeesPaidResult, IFigureListRow } from '@/types';
import { FigureList } from '../../../../components/ui/FigureList';
import { ClientTime } from '../../../../components/ui/ClientTime';
import { cn } from '../../../../lib/cn';
import { useTranslation } from '../../../localization/hooks/useTranslation';
import { useNumberFormat } from '../../../localization/hooks/useNumberFormat';
import { describeFeesPaidSpan } from './describeFeesPaidSpan';
import { formatTrxAmount } from './formatTrxAmount';
import { FeesPaidRentalComparison } from './FeesPaidRentalComparison';
import styles from './FeesPaid.module.scss';

/**
 * The class that tints the headline for each answer. A lookup, so a status
 * added to the union without a tint here fails the type check.
 */
const HEADLINE_CLASS: Readonly<Record<FeesPaidStatus, string>> = {
    burned: styles['headline--burned'],
    covered: styles['headline--covered'],
    quiet: styles['headline--quiet'],
    inactive: styles['headline--quiet']
};

/** The icon beside the headline for each answer, at the size used for a feature icon. */
const HEADLINE_ICON: Readonly<Record<FeesPaidStatus, ReactNode>> = {
    burned: <Flame size={24} aria-hidden="true" />,
    covered: <CheckCircle size={24} aria-hidden="true" />,
    quiet: <Info size={24} aria-hidden="true" />,
    inactive: <Info size={24} aria-hidden="true" />
};

/** Props for {@link FeesPaidResultPanel}. */
interface IFeesPaidResultPanelProps {
    /** The answer the check returned. */
    result: IFeesPaidResult;
}

/**
 * Show one wallet's fees paid answer.
 *
 * @param props - Component props.
 * @param props.result - The answer to show.
 * @returns The headline, the rental comparison when there is one, the figures, and the small print.
 */
export function FeesPaidResultPanel({ result }: IFeesPaidResultPanelProps) {
    const { t } = useTranslation();
    const formatter = useNumberFormat();
    const { status, burn, account, rental, trxUsd } = result;
    const span = describeFeesPaidSpan(result.coveredDays, t);

    /** Write a TRX amount without its unit. */
    const trx = (value: number) => formatTrxAmount(value, formatter);

    /** Write a count or an energy amount as a whole number. */
    const whole = (value: number) => formatter.format(value, { style: 'integer' });

    /** Write a US dollar amount with its sign. */
    const dollars = (value: number, maximumFractionDigits: number) =>
        `$${formatter.format(value, { minimumFractionDigits: 2, maximumFractionDigits })}`;

    /** Write a TRX amount in US dollars at the latest close, or nothing when no price was read. */
    const usd = (value: number) => (trxUsd
        ? t('tools.feesPaid.aboutUsd', 'about {amount}', { amount: dollars(value * trxUsd.priceUsd, 2) })
        : undefined);

    const headlines: Record<FeesPaidStatus, { heading: string; body: string }> = {
        burned: {
            heading: t('tools.feesPaid.headline.burned', 'Burned {amount} TRX on energy fees in {span}', {
                amount: trx(burn?.energyFeeTrx ?? 0),
                span
            }),
            body: t('tools.feesPaid.body.burned', 'This wallet burned TRX for energy on {burning} of the {calls} contract calls it signed.', {
                burning: whole(burn?.burningTransactions ?? 0),
                calls: whole(burn?.transactions ?? 0)
            })
        },
        covered: {
            heading: t('tools.feesPaid.headline.covered', 'No TRX burned for energy in {span}', { span }),
            body: t('tools.feesPaid.body.covered', 'Contract calls signed: {calls}. None of them burned TRX for energy. The wallet\'s staked or delegated energy, or energy the contract paid for, covered them.', {
                calls: whole(burn?.transactions ?? 0)
            })
        },
        quiet: {
            heading: t('tools.feesPaid.headline.quiet', 'No contract calls in {span}', { span }),
            body: t('tools.feesPaid.body.quiet', 'This wallet signed no smart contract call in that time, so it paid no energy fees. Plain TRX transfers use no energy and are not counted.')
        },
        inactive: {
            heading: t('tools.feesPaid.headline.inactive', 'This address has not been activated'),
            body: t('tools.feesPaid.body.inactive', 'No account exists at this address yet, so it has paid no fees. An address is activated the first time it receives TRX.')
        }
    };

    const burnRows: IFigureListRow[] = burn && burn.transactions > 0
        ? [
            { key: 'calls', label: t('tools.feesPaid.figure.calls', 'Contract calls signed'), value: whole(burn.transactions) },
            { key: 'burning', label: t('tools.feesPaid.figure.burning', 'Calls that burned TRX for energy'), value: whole(burn.burningTransactions) },
            {
                key: 'energyFee',
                label: t('tools.feesPaid.figure.energyFee', 'TRX burned for energy'),
                value: trx(burn.energyFeeTrx),
                unit: 'TRX',
                note: burn.energyFeeTrx > 0 ? usd(burn.energyFeeTrx) : undefined,
                tone: burn.energyFeeTrx > 0 ? 'warning' : 'success'
            },
            { key: 'bandwidthFee', label: t('tools.feesPaid.figure.bandwidthFee', 'TRX burned for bandwidth'), value: trx(burn.bandwidthFeeTrx), unit: 'TRX' },
            { key: 'burnedEnergy', label: t('tools.feesPaid.figure.burnedEnergy', 'Energy paid for by burning TRX'), value: whole(burn.burnedEnergy) },
            { key: 'coveredEnergy', label: t('tools.feesPaid.figure.coveredEnergy', 'Energy the wallet already had'), value: whole(burn.coveredEnergy) },
            ...(result.projectedMonthlyFeeTrx !== null
                ? [{
                    key: 'projection',
                    label: t('tools.feesPaid.figure.projection', 'At this pace, every 30 days'),
                    value: trx(result.projectedMonthlyFeeTrx),
                    unit: 'TRX',
                    note: usd(result.projectedMonthlyFeeTrx)
                }]
                : [])
        ]
        : [];

    const accountRows: IFigureListRow[] = account
        ? [
            { key: 'balance', label: t('tools.feesPaid.figure.balance', 'TRX balance'), value: trx(account.balanceTrx), unit: 'TRX' },
            {
                key: 'staked',
                label: t('tools.feesPaid.figure.staked', 'TRX staked for energy'),
                value: trx(account.stakedForEnergyTrx),
                unit: 'TRX',
                note: account.delegatedInTrx > 0
                    ? t('tools.feesPaid.figure.delegatedIn', 'Other wallets delegate the energy of {amount} TRX to it', { amount: trx(account.delegatedInTrx) })
                    : undefined
            },
            {
                key: 'dailyEnergy',
                label: t('tools.feesPaid.figure.dailyEnergy', 'Energy a day from stake and delegation'),
                value: whole(account.dailyEnergy),
                note: status === 'burned' && account.dailyEnergy === 0
                    ? t('tools.feesPaid.figure.noEnergy', 'With no energy of its own, every contract call burns TRX')
                    : undefined
            }
        ]
        : [];

    return (
        <div className={styles.panel}>
            <div className={cn(styles.headline, HEADLINE_CLASS[status])}>
                <span className={styles.headline_icon}>{HEADLINE_ICON[status]}</span>
                <div className={styles.headline_text}>
                    <p className={styles.headline_heading}>{headlines[status].heading}</p>
                    <p className={styles.headline_body}>{headlines[status].body}</p>
                </div>
            </div>

            {result.truncated && (
                <p className={styles.notice}>
                    {t('tools.feesPaid.truncated', 'This wallet signed more contract calls than one check reads, so the figures cover only its newest calls. Oldest call counted:')}
                    {' '}
                    <ClientTime date={result.coveredFrom} format="short" />
                </p>
            )}

            {rental && burn && <FeesPaidRentalComparison rental={rental} burnedTrx={burn.energyFeeTrx} />}

            {burnRows.length > 0 && (
                <section className={styles.figures}>
                    <h3 className={styles.section_title}>{t('tools.feesPaid.figuresTitle', 'Fees on contract calls')}</h3>
                    <FigureList rows={burnRows} />
                </section>
            )}

            {accountRows.length > 0 && (
                <section className={styles.figures}>
                    <h3 className={styles.section_title}>{t('tools.feesPaid.accountTitle', 'This wallet now')}</h3>
                    <FigureList rows={accountRows} />
                </section>
            )}

            {status !== 'inactive' && (
                <p className={styles.small_print}>
                    {t('tools.feesPaid.checkedLabel', 'Checked:')}
                    {' '}
                    <ClientTime date={result.checkedAt} format="short" />
                    {'. '}
                    {t('tools.feesPaid.coversLabel', 'Covers contract calls from')}
                    {' '}
                    <ClientTime date={result.coveredFrom} format="date" />
                    {' – '}
                    <ClientTime date={result.window.end} format="date" />
                    {'.'}
                    {trxUsd && (
                        <>
                            {' '}
                            {t('tools.feesPaid.priceNote', 'Dollar figures use the TRX daily close of {day}, {price}.', {
                                day: trxUsd.day,
                                price: dollars(trxUsd.priceUsd, 4)
                            })}
                        </>
                    )}
                </p>
            )}

            {burnRows.length > 0 && (
                <details className={styles.method}>
                    <summary className={styles.method_summary}>{t('tools.feesPaid.method.title', 'How we worked this out')}</summary>
                    <div className={styles.method_body}>
                        <p>
                            {t('tools.feesPaid.method.counted', 'We add up the receipts of every smart contract call this wallet signed in the period above. A USDT transfer is a contract call. Plain TRX transfers use no energy and are not counted, and neither are calls another wallet signed.')}
                        </p>
                        <p>
                            {t('tools.feesPaid.method.burned', 'TRX burned for energy is what the network took because the wallet did not have enough energy for a call. TRX burned for bandwidth is listed separately. Failed calls are included, because they burn TRX too.')}
                        </p>
                        {rental && (
                            <p>
                                {t('tools.feesPaid.method.rental', 'The rental figure prices the energy this wallet paid for by burning at the cheapest current price among the energy rental markets TronRelic tracks.')}
                            </p>
                        )}
                        {result.projectedMonthlyFeeTrx !== null && (
                            <p>
                                {t('tools.feesPaid.method.projection', 'The 30-day figure assumes the wallet keeps burning at the rate it did in the period above.')}
                            </p>
                        )}
                    </div>
                </details>
            )}
        </div>
    );
}
