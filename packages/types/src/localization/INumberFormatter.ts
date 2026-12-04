/**
 * @fileoverview The number formatter a component receives from
 * `useNumberFormat()`.
 */

import type { INumberFormatOptions } from './INumberFormatOptions.js';

/**
 * Formats figures in one language.
 *
 * The formatter is bound to a language when the hook returns it, so the
 * server and the browser write the same text for one request and the first
 * client render matches the server HTML. A formatter built with no language
 * follows the page.
 *
 * @example
 * ```tsx
 * const { format } = useNumberFormat();
 * return <span>{format(energy, { style: 'integer' })}</span>;
 * ```
 */
export interface INumberFormatter {
    /** Language the formatter writes in, such as `en` or `vi`. */
    language: string;

    /**
     * Write one figure.
     *
     * @param value - The figure. A bigint keeps its full precision.
     * @param options - Kind of figure and fraction digits; see `INumberFormatOptions`.
     * @returns The figure as text in the formatter's language.
     */
    format: (value: number | bigint, options?: INumberFormatOptions) => string;
}
