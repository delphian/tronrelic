/**
 * @fileoverview Options a caller passes to the shared number formatter.
 */

import type { NumberFormatStyle } from './NumberFormatStyle.js';

/**
 * How one figure should be written.
 *
 * Only the style and the number of fraction digits can be chosen. Grouping
 * and the decimal mark always come from the language, which is the point of
 * formatting through the shared formatter. A currency symbol is written by the
 * caller around the formatted number, so "$" stays where English readers of
 * this site expect it in every language.
 */
export interface INumberFormatOptions {
    /** Kind of figure. Defaults to `decimal`. The fraction digits below are ignored for `id`, which never rounds. */
    style?: NumberFormatStyle;

    /** Fewest fraction digits to show, padding with zeros, such as `2` for "1.50". */
    minimumFractionDigits?: number;

    /** Most fraction digits to show, rounding beyond them. */
    maximumFractionDigits?: number;
}
