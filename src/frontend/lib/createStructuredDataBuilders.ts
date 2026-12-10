/**
 * @fileoverview Binds core's structured data builders to one site URL, so a
 * plugin page's server fetchers can use them.
 *
 * A plugin depends on core only through the types package and cannot import
 * the frontend's builders. `buildServerDataContext` hands it this object
 * instead, so a plugin page's JSON-LD names the same publisher `@id` and
 * shapes breadcrumbs, articles, and tool pages the same way core's pages do.
 */

import type { IBreadcrumbItem, IStructuredDataBuilders } from '@/types';
import { absoluteUrl, buildArticleListStructuredData, buildArticleStructuredData } from './seo';
import { buildBreadcrumbStructuredData } from './buildBreadcrumbStructuredData';
import { buildPublisherReference } from './buildPublisherReference';
import { buildWebApplicationStructuredData } from './buildWebApplicationStructuredData';

/**
 * Bind every shared structured data builder to the site URL of the current
 * request.
 *
 * The site URL comes from runtime configuration, so binding it here means a
 * plugin never builds an address or the publisher's `@id` from a value of its
 * own that could disagree with the canonical link.
 *
 * @param siteUrl - Public site URL from runtime config, which every absolute URL and the publisher's `@id` are built from.
 * @returns The builders to give a plugin fetcher as `structuredData` on its server data context.
 */
export function createStructuredDataBuilders(siteUrl: string): IStructuredDataBuilders {
    /**
     * Make a breadcrumb step's address absolute, so a plugin can pass the
     * path `localizeHref` returns and the home step still comes out as the
     * bare origin, the way the canonical link writes it.
     */
    const toAbsoluteStep = (item: IBreadcrumbItem): IBreadcrumbItem => ({ ...item, url: absoluteUrl(siteUrl, item.url) });

    const builders: IStructuredDataBuilders = {
        /** Trail of steps from the home page to the current one. */
        breadcrumb: (items) => buildBreadcrumbStructuredData(items.map(toAbsoluteStep)),
        /** Reference to the site-wide organization the root layout declares. */
        publisher: () => buildPublisherReference(siteUrl),
        /** Tool page block, with the request's site URL added to the plugin's input. */
        webApplication: (input) => buildWebApplicationStructuredData({ ...input, siteUrl }),
        /** Article block, with the request's site URL added to the plugin's input. */
        article: (input) => buildArticleStructuredData({ ...input, siteUrl }),
        /** List of articles, resolved against the request's site URL. */
        articleList: (items) => buildArticleListStructuredData(siteUrl, items)
    };

    return builders;
}
