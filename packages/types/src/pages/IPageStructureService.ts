/**
 * @fileoverview Contract of the pages module's page structure service.
 *
 * The page structure is the one place that says where a CMS page sits in the
 * site. It holds a list of roots, such as Articles and Tools, and under each
 * root an ordered list of pages by content id. A page's breadcrumb trail and
 * the cards on a root's landing page both come from it, so neither depends on
 * the page's address.
 */

import type { IPageStructureLanding } from './IPageStructureLanding.js';
import type { IPageStructureRootInput } from './IPageStructureRootInput.js';
import type { IPageStructureRootView } from './IPageStructureRootView.js';
import type { IPageTrailStep } from './IPageTrailStep.js';

/**
 * Reads and edits the page structure.
 *
 * The editing methods are for the admin Structure tab and refuse bad input
 * with an error whose message is written for the admin. The reading methods
 * serve anonymous requests and only ever describe pages a visitor can reach.
 */
export interface IPageStructureService {
    /**
     * List every root with the pages placed under it, for the Structure tab.
     *
     * @returns The roots in their `order`, each with its pages in landing-page order.
     */
    listRoots(): Promise<IPageStructureRootView[]>;

    /**
     * Create a root with no pages.
     *
     * @param input - The root's fields; `label` and `url` are required.
     * @returns The created root.
     */
    createRoot(input: IPageStructureRootInput): Promise<IPageStructureRootView>;

    /**
     * Change a root's fields, leaving its pages as they are.
     *
     * @param id - The root's id.
     * @param patch - The fields to change.
     * @returns The changed root.
     */
    updateRoot(id: string, patch: Partial<IPageStructureRootInput>): Promise<IPageStructureRootView>;

    /**
     * Delete a root. Its pages are not deleted; they are only no longer
     * placed anywhere.
     *
     * @param id - The root's id.
     */
    deleteRoot(id: string): Promise<void>;

    /**
     * Replace the ordered list of pages under a root. A page listed here that
     * sits under another root is moved, because a page has one place.
     *
     * @param id - The root's id.
     * @param pageIds - Content ids of the pages, in landing-page order.
     * @returns The changed root.
     */
    setRootPages(id: string, pageIds: ReadonlyArray<string>): Promise<IPageStructureRootView>;

    /**
     * Give a page its first place: add it to the end of the root at an
     * address. This is the step that places a newly proposed page, so it
     * never moves a page. A page that already sits under a root stays there.
     *
     * Nothing is placed, and null is returned, when no root has the address,
     * when no page has the id, or when the root is full. None of those is an
     * error, because the caller has already created the page and placing it
     * is an addition to that.
     *
     * @param rootUrl - The address of the root, such as `/tools`.
     * @param pageId - The page's content id.
     * @returns The name and address of the root the page sits under after the
     *   call, or null when it sits under none.
     */
    placeUnderRoot(rootUrl: string, pageId: string): Promise<IPageTrailStep | null>;

    /**
     * List each root's name and address, without its pages. A caller offering
     * a choice of roots, or checking that an address is one, reads this
     * instead of `listRoots`, which also loads every placed page.
     *
     * @returns One step per root, in the roots' `order`.
     */
    listRootSteps(): Promise<IPageTrailStep[]>;

    /**
     * Work out the breadcrumb steps between the home page and a page.
     *
     * @param pageId - The page's content id, or undefined for a page that has none yet.
     * @returns The steps, nearest the home page first; empty when the page is placed nowhere.
     */
    getTrail(pageId: string | undefined): Promise<IPageTrailStep[]>;

    /**
     * Read the landing page this module serves at an address.
     *
     * @param url - The requested address without a language prefix.
     * @param language - The language the landing page is asked for in.
     * @returns The landing page, or null when no root serves one there or the
     *   root has no page a visitor can reach in that language.
     */
    getLanding(url: string, language: string): Promise<IPageStructureLanding | null>;

    /**
     * List the landing pages this module serves in English, for the sitemap.
     *
     * @returns One entry per landing page, with the time its newest card changed.
     */
    listLandingAddresses(): Promise<Array<{ url: string; updatedAt: string }>>;
}
