/**
 * @fileoverview A root of the page structure with the pages placed under it.
 */

import type { IPageStructurePageSummary } from './IPageStructurePageSummary.js';

/**
 * A root as the Structure tab reads and edits it.
 *
 * A root is a second-level starting point of the site, below the home page,
 * such as Articles or Tools. A CMS page is placed under at most one root, by
 * its content id, and that placement decides the page's breadcrumb trail
 * whatever the page's own address is.
 */
export interface IPageStructureRootView {
    /** The root's id, a UUID the module issues. */
    id: string;

    /** The root's name, shown as its breadcrumb step and as the landing page heading. */
    label: string;

    /** The root-relative address the breadcrumb step links to, such as `/articles`. */
    url: string;

    /** Text shown under the landing page heading and to search engines; empty when unset. */
    description: string;

    /** The landing page's `<title>` for search engines; empty when the label and site name are used. */
    seoTitle: string;

    /** Whether the pages module serves the landing page at `url` itself. */
    servesLandingPage: boolean;

    /** Sort position among the roots; lower comes first. */
    order: number;

    /** The pages placed under the root, in the order the landing page lists them. */
    pages: IPageStructurePageSummary[];
}
