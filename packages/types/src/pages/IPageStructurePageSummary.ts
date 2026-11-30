/**
 * @fileoverview A page placed under a root, as the Structure tab lists it.
 */

import type { PageStructurePageStatus } from './PageStructurePageStatus.js';

/**
 * What an admin needs to recognize a placed page and see whether it is live.
 */
export interface IPageStructurePageSummary {
    /** The page's core content id, which is what the structure stores. */
    id: string;

    /** The title of the page's latest edit. */
    title: string;

    /** The current address of the page's latest edit, shown so the admin can tell pages apart. */
    slug: string;

    /** Whether visitors can reach the page now. */
    status: PageStructurePageStatus;
}
