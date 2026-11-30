/**
 * @fileoverview Reads a page's place in the page structure, and gives a new
 * page its place, for callers that must not fail when the structure does.
 *
 * A breadcrumb trail and a place under a root are additions to a page. A
 * failure to read or write the page structure must not stop a page from being
 * served, reviewed, or created, so this wrapper turns such a failure into an
 * empty answer and a log entry, in one place for every caller.
 *
 * The page service is one of those callers, and the page structure reads
 * pages through the page service. The wrapper therefore takes a function
 * that returns the structure and calls it on each use, so it can be built
 * before the structure is configured.
 */

import type { IPageStructureService, IPageTrailStep, ISystemLogService } from '@/types';

/** The page structure calls the wrapper makes. */
export type IPageTrailsStructureAccess = Pick<IPageStructureService, 'getTrail' | 'placeUnderRoot'>;

/**
 * Reads trails from the page structure, and places new pages in it, without
 * ever throwing. A utility built by the module for its page service and
 * controllers, so it is not a singleton.
 */
export class PageTrails {
    /**
     * @param resolveStructure - Returns the page structure, which knows the
     *   root a page is placed under. Called on each use and not once at
     *   construction, because the structure is configured after the page
     *   service this wrapper is handed to.
     * @param logger - The pages module's logger, so a failure reaches its Logs tab.
     */
    constructor(
        private readonly resolveStructure: () => IPageTrailsStructureAccess,
        private readonly logger: ISystemLogService
    ) {}

    /**
     * Read the steps between the home page and a page.
     *
     * @param pageId - The page's core content id, or undefined for a page that has none.
     * @returns The steps, or an empty list when the page is placed nowhere or
     *   the structure could not be read.
     */
    async resolve(pageId: string | undefined): Promise<IPageTrailStep[]> {
        let trail: IPageTrailStep[] = [];
        try {
            trail = await this.resolveStructure().getTrail(pageId);
        } catch (error) {
            this.logger.error({ error, pageId }, 'Failed to read a page breadcrumb trail; the page is served without one');
        }

        return trail;
    }

    /**
     * Give a newly created page its place under the root at an address.
     *
     * The page already exists when this runs, so a failure here is logged
     * and reported as "not placed" instead of being thrown: the caller still
     * has a created page to report, and an admin can place it by hand.
     *
     * @param rootUrl - The address of the root the page's creator named.
     * @param pageId - The new page's core content id.
     * @returns The name and address of the root the page sits under, or null
     *   when it was not placed.
     */
    async place(rootUrl: string, pageId: string): Promise<IPageTrailStep | null> {
        let placedUnder: IPageTrailStep | null = null;
        try {
            placedUnder = await this.resolveStructure().placeUnderRoot(rootUrl, pageId);
        } catch (error) {
            this.logger.error({ error, rootUrl, pageId }, 'Failed to place a new page in the page structure; the page was created without a place');
        }

        return placedUnder;
    }
}

/**
 * The two wrapper calls the page service makes. Declared narrowly so the
 * page service depends on what it uses, and a test can pass two functions.
 */
export type IPagePlacement = Pick<PageTrails, 'resolve' | 'place'>;

/**
 * A placement that knows no roots, for callers with no page structure, such
 * as tests of the page service that do not exercise placement.
 */
export const PLACE_NOWHERE: IPagePlacement = {
    /**
     * Report every page as placed under no root.
     *
     * @returns Always an empty trail.
     */
    resolve: async () => [],

    /**
     * Leave a new page unplaced.
     *
     * @returns Always null.
     */
    place: async () => null
};
