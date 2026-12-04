/**
 * @fileoverview Write a figure in a given language through one cached
 * `Intl.NumberFormat` per language and option set.
 *
 * Readers of Spanish, Portuguese, Russian, and Vietnamese use a comma as the
 * decimal mark, so an English "1,234" reads to them as about 1.2. Formatting
 * through one function lets every figure follow the page's language once a
 * caller passes it, and passing a fixed language, never `undefined`, keeps the
 * server and the browser writing the same text. A call with no locale follows
 * the server's default on the server and the visitor's browser settings in the
 * browser, which breaks hydration.
 *
 * - `Intl.NumberFormat` is slow to construct, so each formatter is built once
 *   and reused.
 * - The `id` style never touches `Intl`, so identifiers stay copyable.
 */

import type { INumberFormatOptions } from './INumberFormatOptions.js';

/** Formatters built so far, keyed by language and options. */
const formatters = new Map<string, Intl.NumberFormat>();

/**
 * Turn the shared style list into `Intl.NumberFormat` options.
 *
 * `integer` forces whole numbers whatever digits the caller asked for, since a
 * rounded figure with fraction digits is a contradiction.
 *
 * @param options - The caller's options, minus the `id` style.
 * @returns The options to build the formatter with.
 */
function toIntlOptions(options: INumberFormatOptions): Intl.NumberFormatOptions {
    const digits: Intl.NumberFormatOptions = {
        minimumFractionDigits: options.minimumFractionDigits,
        maximumFractionDigits: options.maximumFractionDigits
    };
    let result: Intl.NumberFormatOptions;

    switch (options.style) {
        case 'integer':
            result = { maximumFractionDigits: 0 };
            break;
        case 'percent':
            result = { ...digits, style: 'percent' };
            break;
        case 'compact':
            result = { ...digits, notation: 'compact' };
            break;
        default:
            result = digits;
    }

    return result;
}

/**
 * Get the formatter for a language and options, building it on first use.
 *
 * @param language - BCP 47 language code the figure is written in.
 * @param options - Kind of figure and fraction digits.
 * @returns A formatter that can be reused for every figure of that kind.
 */
function formatterFor(language: string, options: INumberFormatOptions): Intl.NumberFormat {
    const key = `${language}|${options.style ?? 'decimal'}|${options.minimumFractionDigits ?? ''}|${options.maximumFractionDigits ?? ''}`;
    let formatter = formatters.get(key);
    if (formatter === undefined) {
        formatter = new Intl.NumberFormat(language, toIntlOptions(options));
        formatters.set(key, formatter);
    }

    return formatter;
}

/**
 * Write one figure in the given language.
 *
 * Components call this through `useNumberFormat()`, which supplies the page's
 * language. Code outside a component, such as a chart's default axis label,
 * calls it directly with a fixed language.
 *
 * @param value - The figure. A bigint keeps its full precision.
 * @param language - BCP 47 language code to write in, such as `en` or `vi`.
 * @param options - Kind of figure and fraction digits. Defaults to `decimal`.
 * @returns The figure as text.
 */
export function formatNumber(value: number | bigint, language: string, options: INumberFormatOptions = {}): string {
    const text = options.style === 'id'
        ? value.toString()
        : formatterFor(language, options).format(value);

    return text;
}
