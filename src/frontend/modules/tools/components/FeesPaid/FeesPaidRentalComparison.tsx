/**
 * @fileoverview The fees paid result's comparison of burning with renting.
 *
 * Shown only for a wallet that burned TRX for energy and only when some
 * component gave a rental price. Two bars on one scale show the TRX burned
 * beside what renting the same energy would have cost, and one sentence
 * states the difference.
 *
 * - The price comes from a plugin, through core's rental quote hook. Core
 *   already reduced the quote's links to paths on this site.
 * - Both links stay on this site. The provider's own page decides whether to
 *   offer a link out, so this panel never links to a provider directly.
 * - A rental that would not have been cheaper is stated as such, never
 *   presented as a saving.
 */
'use client';

import { useId } from 'react';
import type { IFeesPaidRental } from '@/types';
import { ClientTime } from '../../../../components/ui/ClientTime';
import { cn } from '../../../../lib/cn';
import { useTranslation } from '../../../localization/hooks/useTranslation';
import { useNumberFormat } from '../../../localization/hooks/useNumberFormat';
import { useLocalizedHref } from '../../../localization/hooks/useLocalizedHref';
import { formatTrxAmount } from './formatTrxAmount';
import styles from './FeesPaid.module.scss';

/** The narrowest a bar is drawn, in percent, so a small amount is still visible. */
const MIN_BAR_PERCENT = 2;

/** Props for {@link FeesPaidRentalComparison}. */
interface IFeesPaidRentalComparisonProps {
    /** The cheapest rental quote and how it compares with the burn. */
    rental: IFeesPaidRental;
    /** TRX the wallet burned for energy, the figure the rental is compared with. */
    burnedTrx: number;
}

/**
 * Compare what the wallet burned with what renting the energy would have cost.
 *
 * @param props - Component props.
 * @param props.rental - The rental quote and the saving.
 * @param props.burnedTrx - TRX burned for energy.
 * @returns The comparison section.
 */
export function FeesPaidRentalComparison({ rental, burnedTrx }: IFeesPaidRentalComparisonProps) {
    const { t } = useTranslation();
    const formatter = useNumberFormat();
    const localize = useLocalizedHref();
    const headingId = useId();
    const { quote } = rental;
    const provider = quote.providerName;
    const cost = formatTrxAmount(quote.totalTrx, formatter);
    const energy = formatter.format(quote.energy, { style: 'integer' });
    // Both bars share the larger amount as their full width, so their lengths compare directly.
    const scale = Math.max(burnedTrx, quote.totalTrx);

    /** The width of one amount's bar as a share of the larger amount. */
    const barWidth = (value: number) => `${Math.max(MIN_BAR_PERCENT, Math.round((value / scale) * 100))}%`;

    return (
        <section className={styles.rental} aria-labelledby={headingId}>
            <h3 id={headingId} className={styles.section_title}>
                {t('tools.feesPaid.rental.title', 'Burning compared with renting the energy')}
            </h3>

            <dl className={styles.bars}>
                <div className={styles.bar_row}>
                    <dt className={styles.bar_label}>{t('tools.feesPaid.rental.burned', 'Burned')}</dt>
                    <dd className={styles.bar_value}>{formatTrxAmount(burnedTrx, formatter)} TRX</dd>
                    <dd className={styles.bar_track} aria-hidden="true">
                        <span className={cn(styles.bar_fill, styles['bar_fill--burned'])} style={{ width: barWidth(burnedTrx) }} />
                    </dd>
                </div>
                <div className={styles.bar_row}>
                    <dt className={styles.bar_label}>{t('tools.feesPaid.rental.rented', 'Rented from {provider}', { provider })}</dt>
                    <dd className={styles.bar_value}>{cost} TRX</dd>
                    <dd className={styles.bar_track} aria-hidden="true">
                        <span className={cn(styles.bar_fill, styles['bar_fill--rented'])} style={{ width: barWidth(quote.totalTrx) }} />
                    </dd>
                </div>
            </dl>

            <p className={styles.rental_summary}>
                {rental.savingsTrx > 0
                    ? t(
                        'tools.feesPaid.rental.cheaper',
                        'Renting {energy} energy from {provider} at its current price would have cost about {cost} TRX. That is {percent} less than this wallet burned, a difference of {saving} TRX.',
                        {
                            energy,
                            provider,
                            cost,
                            percent: formatter.format(rental.savingsPercent / 100, { style: 'percent', maximumFractionDigits: 0 }),
                            saving: formatTrxAmount(rental.savingsTrx, formatter)
                        }
                    )
                    : t(
                        'tools.feesPaid.rental.notCheaper',
                        'Renting {energy} energy from {provider} at its current price would have cost about {cost} TRX, which is not less than this wallet burned.',
                        { energy, provider, cost }
                    )}
            </p>

            <p className={styles.small_print}>
                {t('tools.feesPaid.rental.basis', 'Rental prices change, so treat this as an estimate. Price last read:')}
                {' '}
                <ClientTime date={quote.capturedAt} format="relative" />
            </p>

            {(quote.providerPath || quote.comparisonPath) && (
                <p className={styles.rental_links}>
                    {quote.providerPath && (
                        <a className="link" href={localize(quote.providerPath)}>
                            {t('tools.feesPaid.rental.providerLink', 'See {provider}', { provider })}
                        </a>
                    )}
                    {quote.comparisonPath && (
                        <a className="link" href={localize(quote.comparisonPath)}>
                            {quote.comparedCount > 1
                                ? t('tools.feesPaid.rental.compareLink', 'Compare {count} energy rental markets', {
                                    count: formatter.format(quote.comparedCount, { style: 'integer' })
                                })
                                : t('tools.feesPaid.rental.compareLinkPlain', 'Compare energy rental markets')}
                        </a>
                    )}
                </p>
            )}
        </section>
    );
}
