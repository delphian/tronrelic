/**
 * @fileoverview The span of chain history a fees paid check can read.
 *
 * The span is read from the stored chain data, never from a configured number
 * of days, so the check's page states the real reach of its answer and stays
 * right when the retention setting changes.
 */

/**
 * The stored chain history that carries fee receipts.
 */
export interface IFeesPaidWindow {
    /** ISO 8601 time of the oldest stored block with receipts. */
    start: string;
    /** ISO 8601 time of the newest stored block with receipts. */
    end: string;
    /** Whole days between the two, at least 1, for the page's "last N days" wording. */
    days: number;
}
