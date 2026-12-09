/**
 * @file IContentTranslationItemPage.ts
 *
 * One page of a translatable type's items, with the total the filter matched,
 * so the localization page's Content tab can page through a type that holds
 * more items than fit on one screen.
 */

import type { IContentTranslationItem } from './IContentTranslationItem.js';

/**
 * A page of translatable items and the size of the full result.
 */
export interface IContentTranslationItemPage {
    /** The type the items belong to. */
    typeId: string;

    /** The items on this page, most recently changed first. */
    items: IContentTranslationItem[];

    /** How many items the query matched across every page. */
    total: number;

    /** The page size applied, after the cap. */
    limit: number;

    /** The offset applied. */
    offset: number;

    /**
     * True when the type holds more items than one listing reads, so `items`
     * and `total` cover only its most recently created part. The Content tab
     * states this beside the count: an administrator comparing it with the
     * type picker's full item count has no other way to learn what was left
     * out, and the omitted items cannot be reached by paging.
     */
    truncated: boolean;
}
