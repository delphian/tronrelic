/**
 * @fileoverview What an article page supplies to describe itself as a
 * Schema.org `Article`.
 *
 * Core's builder and the plugin-facing builder on the server data context both
 * take this shape, so a CMS article and a plugin article carry the same fields
 * and the same publisher. The site URL is not part of it, because each caller
 * binds that from runtime configuration.
 */

/**
 * The fields of an article's `Article` block.
 */
export interface IArticleStructuredDataInput {
    /** The article title, used as the headline. */
    title: string;
    /** The article's search summary; left out of the block when empty. */
    description?: string;
    /** The address this version of the article is served at, language prefix included, such as `/zh/articles/usdt0`. */
    path: string;
    /** ISO date the article was first published. */
    datePublished: string;
    /** ISO date the article last changed. */
    dateModified: string;
    /** The article's social image, as a path or absolute URL. */
    image?: string;
    /** The article's keywords, joined into one comma-separated string in the block. */
    keywords?: string[];
}
