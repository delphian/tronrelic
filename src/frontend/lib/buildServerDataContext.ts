/**
 * @fileoverview Builds the context a plugin page's server fetchers receive.
 *
 * A plugin page can declare a `serverDataFetcher` for its body and a
 * `serverMetadataFetcher` for its `<head>`. Both receive an
 * `IServerDataContext`, and two routes run them: the public catch-all route
 * (both fetchers) and the `/system/plugins/[...slug]` admin route (the data
 * fetcher). Building the context in one place means every fetcher gets the
 * same backend URL, site URL, translator, link localizer, forwarded visitor
 * headers, backend fetch helper, and structured data builders, so a page's
 * metadata and body cannot disagree about the language they are written in,
 * every backend call they make is attributed to the visitor, and its JSON-LD
 * names the same publisher as core's pages.
 */

import 'server-only';
import { headers } from 'next/headers';
import type { IServerDataContext } from '@/types';
import { localizeHref } from '@/types';
import { getServerSideApiUrlWithPath } from './api-url';
import { getServerConfig } from './serverConfig';
import { pickVisitorHeaders } from './pickVisitorHeaders';
import { createStructuredDataBuilders } from './createStructuredDataBuilders';
import { fetchLocalizationSeed, getServerTranslator } from '../modules/localization/server';

/**
 * Build the server data context for one plugin page render.
 *
 * The translator is bound to the plugin's id, the same namespace
 * `context.useTranslation()` uses in the plugin's components, so a key a
 * fetcher translates and the same key rendered in the page body share one
 * stored translation.
 *
 * `forwardedHeaders` carries the visitor's address, Cloudflare location, and
 * browser headers, and `fetchBackend` sends them on every backend call. A
 * fetcher's backend call leaves from this container, so without them a
 * per-IP rate limiter on the route counts every visitor as one client, and a
 * route that decides from the visitor's country sees none.
 *
 * `localizeHref` is bound to the request's language and the public
 * localization snapshot, so a fetcher linking to another page gets the
 * translated address only where that page is published in the language. The
 * seed it reads is the same one `getServerTranslator` reads, and both go
 * through the Next.js fetch cache, so the second read costs no backend call.
 *
 * `structuredData` is core's JSON-LD builders bound to the same `siteUrl`, so
 * a plugin page's structured data and its canonical link name one address.
 *
 * @param pluginId - Id of the plugin that owns the page; scopes the translator's keys.
 * @param slug - Requested URL path, given to the fetcher as `path` so a wildcard page knows which resource was asked for.
 * @param lang - The `[lang]` route parameter of the request, which decides the translator's language.
 * @returns The context to pass to the page's fetchers.
 */
export async function buildServerDataContext(pluginId: string, slug: string, lang: string): Promise<IServerDataContext> {
    const [{ siteUrl }, translator, { language, config }, requestHeaders] = await Promise.all([
        getServerConfig(),
        getServerTranslator(Promise.resolve({ lang }), pluginId),
        fetchLocalizationSeed(lang),
        headers()
    ]);

    const apiBaseUrl = getServerSideApiUrlWithPath();
    const forwardedHeaders = pickVisitorHeaders(requestHeaders);

    /**
     * Call a backend path with the visitor's headers, so a plugin fetcher
     * cannot forget to attach them. Headers the caller passes win over a
     * forwarded header of the same name.
     */
    const fetchBackend = (path: string, init?: RequestInit): Promise<Response> => {
        const merged = new Headers(forwardedHeaders);
        new Headers(init?.headers).forEach((value, name) => merged.set(name, value));
        return fetch(`${apiBaseUrl}${path}`, { ...init, headers: merged });
    };

    /**
     * Localize one link for this request, so a plugin fetcher never links a
     * translated page to an address that is not published in its language.
     * Pass `href` as it would be written on an English page, such as `/`.
     */
    const localizeRequestHref = (href: string): string => localizeHref(href, language, config);

    return {
        apiBaseUrl,
        siteUrl,
        path: slug,
        translator,
        localizeHref: localizeRequestHref,
        forwardedHeaders,
        fetchBackend,
        structuredData: createStructuredDataBuilders(siteUrl)
    };
}
