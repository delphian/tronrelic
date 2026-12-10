/**
 * @fileoverview What a tool page supplies to describe itself as a Schema.org
 * `WebApplication`.
 *
 * Core's builder and the plugin-facing builder on the server data context both
 * take this shape, so a core tool page and a plugin tool page describe
 * themselves with the same fields. The site URL is not part of it, because
 * each caller binds that from runtime configuration.
 */

/**
 * The fields of a tool page's `WebApplication` block.
 */
export interface IWebApplicationStructuredDataInput {
    /** The page title, used as the application's name. */
    title: string;
    /** The page's search summary; left out of the block when empty. */
    description?: string;
    /** The address this version of the page is served at, language prefix included, such as `/zh/tools/whales`. */
    path: string;
    /**
     * ISO date of the page's last change. Left out of the block when absent,
     * because a tool page that stores no change date, as many plugin pages
     * do, must not invent one.
     */
    dateModified?: string;
    /** The page's social image, as a path or absolute URL. */
    image?: string;
    /** The page's keywords, joined into one comma-separated string in the block. */
    keywords?: string[];
}
