/**
 * @file IContentTranslationItem.ts
 *
 * One item of a translatable type, as the localization page's Content tab
 * lists it: enough to recognise the item, see which languages it has, and
 * open core's translation editor for it, without reading any translated text.
 */

import type { IContentTranslationStatus } from './IContentTranslationStatus.js';

/**
 * A translatable item and the state of each of its translations.
 */
export interface IContentTranslationItem {
    /** Core content id of the item, which the translation editor and routes take. */
    contentId: string;

    /**
     * The item's title from its type's `describe`, so the list reads the way
     * the curation queue does. Falls back to the content id when the type
     * gives no title.
     */
    title: string;

    /**
     * The first address the item is served at, from the type's
     * `listPublicPaths`, or null when the type serves it at no address of its
     * own (such as copy shown inside another page).
     */
    publicPath: string | null;

    /** When the item last changed, as ISO-8601. */
    updatedAt: string;

    /** Each language the item has a translation or a proposal in, ordered by language. */
    statuses: IContentTranslationStatus[];
}
