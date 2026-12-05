/**
 * @fileoverview Shape of one section on a category landing page.
 *
 * A landing page with many children groups their cards under headings taken
 * from each child's `section` text. `groupLandingSections` produces these
 * groups from the resolved children, and `CategoryLandingPage` renders one
 * `<h2>` and card grid per group, plus a jump link to each.
 */

/**
 * One group of child cards on a category landing page.
 *
 * @template T - The child item type, kept generic so the grouping works on
 *   whatever shape the landing page received.
 */
export interface ILandingSection<T> {
    /**
     * Stable `id` for the section's heading, which the jump links target.
     * It comes from the English heading, so it stays the same on translated
     * pages and a shared `#section-...` link opens the same section.
     */
    id: string;
    /**
     * The heading as the children spelled it, after trimming. Undefined for
     * the group of children that set no section, which the page titles
     * "Other", and for the single group returned when no child sets one.
     */
    heading?: string;
    /** The children in this section, in their menu order. */
    items: T[];
}
