/**
 * @fileoverview One page listed on a root's landing page.
 */

/**
 * A card on a root's landing page. The text is the page's own title and
 * description, in the language the landing page was asked for, so a card
 * needs no text of its own and is translated along with its page.
 */
export interface IPageStructureLandingCard {
    /** The page's current address without a language prefix. */
    slug: string;

    /** The page's title in the requested language. */
    title: string;

    /** The page's description in the requested language; empty when it has none. */
    description: string;

    /** ISO 8601 time the page, or its translation, last changed. */
    updatedAt: string;
}
