/**
 * @fileoverview The landing page the pages module serves for a root.
 */

import type { IPageStructureLandingCard } from './IPageStructureLandingCard.js';

/**
 * What the site's page route needs to draw a root's landing page: the root's
 * own name and description, in English for the route to translate, and one
 * card per page visitors can reach in the requested language.
 */
export interface IPageStructureLanding {
    /** The root's English name, used as the page heading. */
    label: string;

    /** The root's address without a language prefix, such as `/articles`. */
    url: string;

    /** The root's English description; empty when unset. */
    description: string;

    /** The root's English `<title>` for search engines; empty when unset. */
    seoTitle: string;

    /** The served pages under the root, in the order the admin set. Never empty. */
    cards: IPageStructureLandingCard[];
}
