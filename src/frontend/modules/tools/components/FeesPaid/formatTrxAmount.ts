/**
 * @fileoverview Writing a TRX amount in the fees paid result.
 *
 * Fee amounts range from a fraction of a TRX of bandwidth to thousands of TRX
 * of energy. Two decimals suit the large ones and would round a small one to
 * zero, which would read as "no fee" beside a wallet that did pay one.
 */

import type { INumberFormatter } from '@/types';

/**
 * Write a TRX amount with two decimals, or four when it is below one TRX.
 *
 * @param value - The amount in TRX.
 * @param formatter - The page's number formatter, so the server HTML and the browser agree.
 * @returns The amount as text, without the unit.
 */
export function formatTrxAmount(value: number, formatter: INumberFormatter): string {
    const small = value !== 0 && Math.abs(value) < 1;

    return formatter.format(value, { maximumFractionDigits: small ? 4 : 2 });
}
