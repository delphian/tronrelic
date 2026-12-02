import type { ComponentType } from 'react';
import type { IFrontendPluginContext } from './IFrontendPluginContext.js';
import type { ITranslator } from '../localization/ITranslator.js';

/**
 * Server-side context provided to a plugin page's `serverDataFetcher` during SSR.
 *
 * Plugins use these values to construct URLs for backend fetches without
 * importing frontend internals or hardcoding environment variables. The context
 * is built by the catch-all route immediately before invoking serverDataFetcher
 * and reflects the request-time runtime configuration.
 */
export interface IServerDataContext {
    /**
     * Backend API base URL for server-side fetches, including the /api suffix.
     * In Docker deployments this resolves to the internal Docker network URL
     * (e.g. http://backend:4000/api); locally it's http://localhost:4000/api.
     */
    apiBaseUrl: string;

    /**
     * Public site URL from runtime config (e.g., https://tronrelic.com).
     * Use this when building absolute URLs in fetched data.
     */
    siteUrl: string;

    /**
     * The actual URL path being rendered (e.g., '/blog/my-post').
     *
     * Essential for wildcard pages, whose registered `path` (e.g. '/blog/*')
     * does not identify the concrete resource requested — fetchers derive
     * route parameters by stripping their declared prefix from this value.
     * Optional so plugins compiled against older core versions (which did not
     * supply it) still typecheck; current core always populates it.
     */
    path?: string;

    /**
     * Translator for the language the request was routed to, with keys scoped
     * to the plugin that owns the page.
     *
     * A fetcher runs outside any React component, so it cannot call
     * `context.useTranslation()`. Without this, a page published in another
     * language would still send search engines an English title, description,
     * and structured data. `translator.t` uses the same namespace and catalog
     * as the hook, so a key the page body renders and the same key used here
     * return the same text, and keys used only here are still reported to
     * `/system/localization`. `translator.language` is the routed language,
     * such as `en` or `zh`.
     */
    translator: ITranslator;

    /**
     * Point an on-site link at the version of its target in the request's
     * language, but only where that target is published in it.
     *
     * A translated page that links to another page, such as a breadcrumb's
     * Home step in structured data, cannot just add the language prefix:
     * `/zh` returns 404 unless the route covering `/` is published in
     * Chinese, and that is decided on `/system/localization` independently of
     * the page doing the linking. This applies the same rule as the
     * middleware and `context.useLocalizedHref()`, so a link resolves to the
     * translated page where one exists and to the English page otherwise.
     * Absolute URLs, and every link on an English page, are returned
     * unchanged.
     *
     * Optional so plugins compiled against older core versions (which did not
     * supply it) still typecheck; fall back to the unprefixed path when it is
     * absent: `ctx.localizeHref?.('/') ?? '/'`.
     */
    localizeHref?: (href: string) => string;

    /**
     * Headers that describe the visitor to the backend, so a backend route
     * called during the render sees the same visitor the page does.
     *
     * A fetcher runs inside the frontend container, so its request reaches
     * the backend from that container's address and without the browser's
     * headers. A route with a per-IP rate limit would then count every
     * visitor as one client, and a route that decides from the visitor's
     * location, such as one asking the `'sanctions'` service, would see no
     * country at all. This holds every visitor header the frontend forwards
     * that the inbound request carried: the address chain (`x-forwarded-for`),
     * the Cloudflare headers (`cf-ray`, `cf-ipcountry`, `cf-connecting-ip`,
     * `x-client-asn`, `x-client-region`), the user agent, `referer`,
     * `accept-language`, and the client-hint and fetch-metadata headers. It
     * never holds cookies, so it is safe to send to another origin.
     *
     * Prefer `fetchBackend`, which sends them for you. Leave them off a fetch
     * that asks Next to cache the response, with `next: { revalidate }` or
     * `cache: 'force-cache'`. Next includes the request headers in its data
     * cache key, so per-visitor headers give every visitor a cache entry of
     * their own and turn one shared read into one backend call per visitor.
     *
     * Optional so plugins compiled against older core versions (which did not
     * supply it) still typecheck; spreading `undefined` sends no headers.
     */
    forwardedHeaders?: Record<string, string>;

    /**
     * Fetch a backend path with the visitor's headers attached, so the
     * backend route sees the visitor's address and location the same way it
     * would if the browser had called it.
     *
     * `path` is relative to `apiBaseUrl` and starts with a slash, such as
     * `/plugins/my-plugin/items`. Headers given in `init` are sent too, and
     * win over a forwarded header of the same name. Use plain `fetch` with
     * `apiBaseUrl` for a read that is the same for every visitor and should
     * be cached by Next, for the cache-key reason given on `forwardedHeaders`.
     *
     * Optional so plugins compiled against older core versions (which did not
     * supply it) still typecheck. Fall back to
     * `fetch(`${ctx.apiBaseUrl}${path}`, { headers: { ...ctx.forwardedHeaders } })`
     * when it is absent.
     */
    fetchBackend?: (path: string, init?: RequestInit) => Promise<Response>;
}

/**
 * Dynamic SEO metadata returned by a page's `serverMetadataFetcher`.
 *
 * Static `IPageConfig` SEO fields describe a page whose content is fixed at
 * registration time. A wildcard page renders a different resource per URL, so
 * its metadata must be computed per request. This shape mirrors the static
 * fields; values returned here override the corresponding static field.
 */
export interface IPluginPageMetadata {
    /** Page title for <title>, og:title, and twitter:title. */
    title?: string;

    /** Page description for <meta description>, og:description, and twitter:description. */
    description?: string;

    /** SEO keywords for <meta name="keywords">. */
    keywords?: string[];

    /** Open Graph image URL (relative to siteUrl or absolute). */
    ogImage?: string;

    /**
     * True pixel dimensions of {@link ogImage}, supplied together or not at all.
     * Core emits `og:image:width`/`og:image:height` only when both are present —
     * see the same pair on {@link IPageConfig} for why a guessed value is worse
     * than none.
     */
    ogImageWidth?: number;
    ogImageHeight?: number;

    /** Open Graph type; use 'article' for time-stamped content. */
    ogType?: 'website' | 'article';

    /**
     * ISO 8601 first-publication timestamp for `article:published_time`.
     * Only meaningful with `ogType: 'article'`; the catch-all route threads it
     * into the Open Graph article tags so time-stamped content exposes its
     * publish date to crawlers and social scrapers, not only inside JSON-LD.
     */
    publishedTime?: string;

    /**
     * ISO 8601 last-modification timestamp for `article:modified_time`.
     * Pairs with {@link publishedTime}; same article-only semantics.
     */
    modifiedTime?: string;

    /** Canonical URL override for search-engine signal consolidation. */
    canonical?: string;

    /** If true, instructs search engines not to index this page. */
    noindex?: boolean;

    /** Schema.org JSON-LD injected as a <script type="application/ld+json"> tag. */
    structuredData?: Record<string, unknown>;

    /**
     * Send the visitor to another on-site path instead of rendering this page.
     *
     * A wildcard page whose resource moved, such as a blog post whose slug
     * changed, returns the resource's current path here so links and search
     * results pointing at the old address keep working. A plugin page cannot
     * issue a redirect any other way, because the catch-all route owns the
     * response.
     *
     * Give the unprefixed English path, such as `/blog/new-slug`. Core adds
     * the language prefix of the request, so a visitor on `/zh/blog/old-slug`
     * lands on `/zh/blog/new-slug`. The redirect is temporary (HTTP 307), the
     * same as a renamed CMS page: a permanent redirect is cached by browsers
     * with no expiry, so renaming a resource back to an old address would send
     * those visitors around a loop.
     *
     * Core ignores, and logs, a value that is not a path on this site (one
     * that does not start with a single `/`) or that names the path already
     * being rendered. Every other field is ignored when this one is applied.
     */
    redirect?: string;
}

/**
 * Page configuration for plugin routes.
 *
 * Defines routable pages provided by a plugin. Each page config maps a URL path
 * to a React component, enabling plugins to own their full-stack features including
 * UI presentation, SEO metadata, and server-side data fetching without modifying
 * core routing infrastructure.
 *
 * Plugin page components receive an IFrontendPluginContext prop containing UI
 * components, API client, WebSocket access, and other utilities needed to build
 * features without importing from the frontend app. They optionally receive
 * `initialData` produced server-side by `serverDataFetcher`, enabling true SSR
 * of plugin pages.
 *
 * SEO fields (title, description, keywords, ogImage, structuredData) are read
 * server-side by the catch-all route's generateMetadata function and injected
 * into the page <head>. This means crawlers and social link previewers see fully
 * populated metadata without executing JavaScript.
 */
export interface IPageConfig {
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
     * React component to render for this route.
     *
     * The component receives IFrontendPluginContext as a prop, providing access
     * to UI components, charts, API client, and WebSocket for real-time updates.
     * It optionally receives `initialData` produced by `serverDataFetcher` —
     * plugins that pre-fetch data server-side should accept this prop and use
     * it as initial state instead of fetching in useEffect.
     *
     * @example
     * ```typescript
     * function MyPage({ context, initialData }: { context: IFrontendPluginContext; initialData?: { items: Item[] } }) {
     *     const { ui, api, websocket } = context;
     *     const [items, setItems] = useState(initialData?.items ?? []);
     *     return <ui.Card>...</ui.Card>;
     * }
     * ```
     */
    component: ComponentType<{
        context: IFrontendPluginContext;
        /**
         * SSR-fetched data forwarded by the catch-all route from
         * `serverDataFetcher`. Typed as `unknown` so plugin authors are
         * forced to narrow (cast or runtime-validate) before use, rather
         * than silently relying on a shape the fetcher might not return.
         */
        initialData?: unknown;
    }>;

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
     * Throw on transient failures instead — thrown errors are caught and the
     * route falls back to the static fields, so a brief backend outage never
     * serves 404s to crawlers.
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
