/**
 * Everything about a plugin page except the component that draws it.
 *
 * The frontend server reads a page's path, search-engine fields, and fetchers
 * while it renders the catch-all route, and it must not import the page's
 * component to do so. Next.js adds every client component it finds in a
 * server component's imports to that route's first download, including one
 * behind `next/dynamic`, so a server-side registry that held components would
 * send every plugin's pages to every visitor. A plugin therefore declares its
 * pages in `src/frontend/pages.ts` with this type, which the server reads, and
 * attaches each component in `frontend.ts`, which only the browser bundle
 * imports. `IPageConfig` is this type plus the component.
 */
import type { IServerDataContext } from './IServerDataContext.js';
import type { IPluginPageMetadata } from './IPluginPageMetadata.js';

/**
 * A routable plugin page as the server sees it: its address, its static
 * search-engine fields, and the fetchers that run while it renders.
 *
 * SEO fields (title, description, keywords, ogImage, structuredData) are read
 * server-side by the catch-all route's generateMetadata function and injected
 * into the page <head>, so crawlers and social link previewers see fully
 * populated metadata without executing JavaScript.
 */
export interface IPluginPageDeclaration {
    /** Plugin identifier (set automatically by the registry) */
    pluginId?: string;

    /**
     * URL path (e.g., '/whales', '/my-plugin/settings').
     *
     * A path ending in '/*' registers a wildcard page (e.g. '/blog/*') that
     * matches any strictly deeper path — '/blog/*' matches '/blog/my-post'
     * and '/blog/2026/recap' but never '/blog' itself (register '/blog'
     * separately for the index page). Exact registrations always win over
     * wildcards; among overlapping wildcards the longest prefix wins.
     * Wildcard pages should pair `serverDataFetcher`/`serverMetadataFetcher`
     * with `IServerDataContext.path` to resolve the concrete resource.
     */
    path: string;

    /**
     * Optional async function to fetch initial data server-side before rendering.
     *
     * If defined, the catch-all route awaits this during SSR and passes the result
     * as the `initialData` prop to the page component. This enables full server-side
     * rendering of plugin pages — the data appears in the initial HTML so crawlers
     * see it without executing JavaScript, and users see no loading flash.
     *
     * The function receives an IServerDataContext containing the backend API URL,
     * the public site URL, and the concrete requested path (`ctx.path` — essential
     * for wildcard pages to resolve which resource to fetch), so plugins can fetch
     * from their own backend without importing frontend internals or hardcoding
     * environment variables.
     *
     * The returned data must be JSON-serializable because it crosses the React
     * Server Components boundary. Functions, class instances, Maps, Sets, and
     * component references will fail. Stick to plain objects, arrays, strings,
     * numbers, booleans, and null.
     *
     * Errors thrown by this function are caught and logged; the page renders
     * without initialData rather than 500ing.
     *
     * @example
     * ```typescript
     * serverDataFetcher: async (ctx) => {
     *     const response = ctx.fetchBackend
     *         ? await ctx.fetchBackend('/plugins/my-plugin/data')
     *         : await fetch(`${ctx.apiBaseUrl}/plugins/my-plugin/data`, { headers: { ...ctx.forwardedHeaders } });
     *     const data = await response.json();
     *     return { items: data.items };
     * }
     * ```
     */
    serverDataFetcher?: (ctx: IServerDataContext) => Promise<unknown>;

    /**
     * Optional async function computing per-request SEO metadata during SSR.
     *
     * Static SEO fields cannot describe a wildcard page's concrete resource
     * (a specific blog post, a specific record), so crawlers would see one
     * generic title for every URL. When defined, the catch-all route invokes
     * this before rendering and merges the returned fields over the static
     * ones for <head> generation.
     *
     * Returning `null` is an authoritative "resource not found": the route
     * emits noindex metadata and renders a 404. Only return `null` when the
     * backend definitively reported the resource absent (e.g. HTTP 404).
     * Throw on transient failures instead, so a brief backend outage never
     * serves 404s to crawlers. The route catches the error and falls back to
     * the static fields when they include both `title` and `description`;
     * when they do not, the request fails with HTTP 500 rather than going out
     * with the home page's metadata and no canonical link.
     *
     * Returning an object with `redirect` set sends the visitor to that path
     * instead, before `serverDataFetcher` runs; see
     * {@link IPluginPageMetadata.redirect}.
     *
     * The static `title`, `description`, and `structuredData` are not
     * translated. A page that is published in other languages returns those
     * fields from here, built with `ctx.translator.t`, so a translated page
     * describes itself in its own language.
     */
    serverMetadataFetcher?: (ctx: IServerDataContext) => Promise<IPluginPageMetadata | null>;

    /** Page title for SEO. Used in <title>, og:title, and twitter:title. */
    title?: string;

    /** Page description for SEO. Used in <meta description>, og:description, and twitter:description. */
    description?: string;

    /** SEO keywords. Used in <meta name="keywords">. */
    keywords?: string[];

    /**
     * Open Graph image URL for social link previews (Facebook, Twitter, Slack, Discord).
     * Can be a relative path (resolved against siteUrl) or an absolute URL.
     * Recommended dimensions: 1200x630.
     */
    ogImage?: string;

    /**
     * True pixel dimensions of {@link ogImage}, supplied together or not at all.
     *
     * Core emits `og:image:width`/`og:image:height` only when a page declares
     * both, because a crawler lays the card out from those numbers before the
     * bytes arrive: values that disagree with the file mis-render the preview
     * or get it dropped, which is strictly worse than making the crawler
     * measure the image itself. Declare them only for an asset whose size is
     * genuinely known — a fixed file, or a resized derivative whose output
     * dimensions the resizer reported back.
     */
    ogImageWidth?: number;
    ogImageHeight?: number;

    /**
     * Open Graph type. Defaults to 'website'.
     * Use 'article' for time-stamped content like blog posts or news.
     */
    ogType?: 'website' | 'article';

    /**
     * ISO 8601 first-publication timestamp for time-stamped pages, emitted as
     * `article:published_time` when `ogType` is `'article'`. Wildcard pages
     * typically supply this per-request via `serverMetadataFetcher` instead of
     * declaring it statically here.
     */
    publishedTime?: string;

    /**
     * ISO 8601 last-modification timestamp, emitted as `article:modified_time`.
     * Pairs with {@link publishedTime}.
     */
    modifiedTime?: string;

    /**
     * Optional canonical URL override.
     * Set this when the page is reachable from multiple paths and you want
     * search engines to consolidate signals to one canonical URL. If omitted,
     * this page config does not request an explicit canonical override and
     * the catch-all route emits no `<link rel="canonical">` for the page.
     */
    canonical?: string;

    /**
     * If true, instructs search engines not to index this page.
     * Use for admin pages, settings screens, and transient content.
     */
    noindex?: boolean;

    /**
     * Schema.org structured data (JSON-LD) for rich search results.
     * Injected as a <script type="application/ld+json"> tag in the page head.
     *
     * @example
     * ```typescript
     * structuredData: {
     *     '@context': 'https://schema.org',
     *     '@type': 'WebApplication',
     *     name: 'My Plugin',
     *     applicationCategory: 'FinanceApplication',
     *     offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' }
     * }
     * ```
     */
    structuredData?: Record<string, unknown>;

    /** Whether this page requires authentication */
    requiresAuth?: boolean;

    /** Whether this page requires admin privileges */
    requiresAdmin?: boolean;
}
