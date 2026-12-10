/**
 * @fileoverview One page in a page flow result.
 *
 * Why it exists: a page flow lists the pages visitors went to after the chosen
 * page, both the very next page and every page reached later in the same visit.
 * Both lists use this row, so the backend, the AI tool, and the admin panel
 * agree on what each figure counts.
 */

/**
 * A page reached from the chosen page, with how many visits reached it.
 */
export interface IPageFlowStep {
    /** The page's path, such as `/resource-markets`. */
    path: string;

    /** Visits that reached this page. A visit counts once per page however many times it viewed it. */
    sessions: number;

    /** Distinct browsers behind those visits, the same Visitor measure every traffic figure uses. */
    visitors: number;
}
