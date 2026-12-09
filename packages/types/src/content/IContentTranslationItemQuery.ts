/**
 * @file IContentTranslationItemQuery.ts
 *
 * Asks for one page of a translatable type's items for the localization
 * page's Content tab, optionally narrowed to the items in one state for one
 * language, so an operator can work through what a language still lacks.
 */

import type { ContentTranslationFilter } from './ContentTranslationFilter.js';

/**
 * A request for one page of a translatable type's items.
 */
export interface IContentTranslationItemQuery {
    /** The translatable managed content type to list. */
    typeId: string;

    /**
     * Language the `status` filter is judged against. Required when `status`
     * is anything but `all`; ignored otherwise.
     */
    language?: string;

    /** Which items to list; `all` when absent. */
    status?: ContentTranslationFilter;

    /** Items per page; capped at `MAX_CONTENT_TRANSLATION_PAGE_SIZE`. */
    limit?: number;

    /** Items to skip before the page starts. */
    offset?: number;
}
