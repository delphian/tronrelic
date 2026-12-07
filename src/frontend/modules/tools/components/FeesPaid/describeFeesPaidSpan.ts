/**
 * @fileoverview Wording for the number of days a fees paid check covers.
 *
 * The form and the result both name the span, and the number comes from the
 * stored chain data, so it can be one day on a new deployment. Wording it in
 * one place keeps "the last day" from being written as "the last 1 days" in
 * either.
 */

import type { ITranslator } from '@/types';

/**
 * Word a number of days as a phrase that fits inside a sentence.
 *
 * @param days - Whole days the figures cover, at least 1.
 * @param t - The page's translate function.
 * @returns A phrase such as "the last 21 days".
 */
export function describeFeesPaidSpan(days: number, t: ITranslator['t']): string {
    return days === 1
        ? t('tools.feesPaid.span.day', 'the last day')
        : t('tools.feesPaid.span.days', 'the last {days} days', { days });
}
