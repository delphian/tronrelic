/**
 * @fileoverview One entry of a Schema.org `ItemList` of articles.
 *
 * A page that lists articles, such as a section landing page, describes the
 * list to search engines entry by entry. Core's builder and the plugin-facing
 * builder on the server data context both take this shape.
 */

/**
 * One article in a list of articles.
 */
export interface IArticleListItem {
    /** The article title, used as the entry's name. */
    title: string;
    /** The article's address, as a path or absolute URL, language prefix included. */
    href: string;
    /** ISO date the article last changed. */
    updatedAt: string;
    /** ISO date the article was first published, when the source records one. */
    publishedAt?: string;
}
