/**
 * @fileoverview One goal reached during the visits a page flow follows.
 *
 * Why it exists: the pages a visitor moved to only matter if some of those
 * visits ended in a result, such as a click through to an energy rental
 * market. A page flow reports the goals reached after the chosen page, so an
 * operator can see whether the route through it pays off.
 */

/**
 * A goal reached in the followed visits, counted from the first view of the
 * chosen page until the visit ended.
 */
export interface IPageFlowGoal {
    /** The goal name, such as `resource-markets:outbound-click`. */
    goal: string;

    /** Every goal event of this name inside the followed visits. */
    events: number;

    /** Followed visits that reached the goal at least once. */
    sessions: number;

    /** Distinct browsers behind those visits. */
    visitors: number;
}
