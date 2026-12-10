/**
 * @fileoverview The Schema.org structured data builders core hands a plugin
 * page's server fetchers.
 *
 * Core writes its own JSON-LD through shared builders, so every block names
 * the site's publisher by the same `@id` and shapes a breadcrumb trail the
 * same way. A plugin may only depend on core's types, not import the
 * frontend's code, so it receives the same builders on
 * `IServerDataContext.structuredData`, already bound to the site URL.
 */

import type { IBreadcrumbItem } from './IBreadcrumbItem.js';
import type { IWebApplicationStructuredDataInput } from './IWebApplicationStructuredDataInput.js';
import type { IArticleStructuredDataInput } from './IArticleStructuredDataInput.js';
import type { IArticleListItem } from './IArticleListItem.js';

/**
 * Builders for the structured data blocks core writes, bound to this site.
 *
 * Each returns a JSON-LD object for the page's `structuredData`, or for a
 * block inside a `@graph`. Write a block into markup with
 * `serializeInlineJson`, never `JSON.stringify` alone.
 */
export interface IStructuredDataBuilders {
    /**
     * Build a `BreadcrumbList` for a trail from the home page to the current
     * page, so search engines show the trail in place of the URL.
     *
     * @param items - The steps in order, each a real page given as a path or an absolute URL; paths are made absolute against the site URL. Build each path with `localizeHref` so a translated trail stays in its language.
     * @returns The block, or null when the trail has fewer than two steps and says nothing the URL does not.
     */
    breadcrumb(items: IBreadcrumbItem[]): Record<string, unknown> | null;

    /**
     * Build the reference to the site's `Organization`, which the root layout
     * declares once, for a block's `publisher` or `author` field.
     *
     * @returns An `Organization` node carrying the shared `@id`, so search engines join it to the site-wide entity rather than reading a second organization.
     */
    publisher(): Record<string, unknown>;

    /**
     * Build a `WebApplication` block for a page that is a tool a visitor
     * uses, such as a calculator, rather than an article they read.
     *
     * @param input - The page's title, address, last change, and optional description, image, and keywords.
     * @returns The block, with the site's publisher attached.
     */
    webApplication(input: IWebApplicationStructuredDataInput): Record<string, unknown>;

    /**
     * Build an `Article` block for a page of dated writing.
     *
     * @param input - The article's title, address, dates, and optional description, image, and keywords.
     * @returns The block, with the site's publisher and the page as its main entity.
     */
    article(input: IArticleStructuredDataInput): Record<string, unknown>;

    /**
     * Build an `ItemList` describing a page's list of articles, in the order
     * the page shows them.
     *
     * @param items - The listed articles, each with its title, address, and dates.
     * @returns The block, numbering the entries from one.
     */
    articleList(items: IArticleListItem[]): Record<string, unknown>;
}
