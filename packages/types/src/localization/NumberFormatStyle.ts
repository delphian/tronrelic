/**
 * @fileoverview The kinds of figure the shared number formatter knows how to
 * write.
 *
 * A short fixed list, rather than raw `Intl.NumberFormat` options, keeps every
 * figure of one kind written the same way across core and plugins, and keeps
 * identifiers such as block heights out of locale grouping, where "78.123.456"
 * could not be pasted into a search.
 */

/**
 * The kind of figure being formatted.
 *
 * - `decimal`: grouped, with up to three fraction digits unless the options
 *   say otherwise. The same output as `toLocaleString()` in that language.
 * - `integer`: grouped and rounded to a whole number.
 * - `percent`: a fraction written as a percentage, so `0.25` becomes "25%".
 * - `compact`: a short form such as "1.2M" for figures in tight spaces.
 * - `id`: plain digits with no grouping in any language, for block heights,
 *   timestamps, and other values a reader may copy.
 */
export type NumberFormatStyle = 'decimal' | 'integer' | 'percent' | 'compact' | 'id';
