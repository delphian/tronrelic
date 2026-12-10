/**
 * The request context core hands a plugin page's server fetchers.
 *
 * A page's `serverDataFetcher` and `serverMetadataFetcher` run inside the
 * frontend server while it renders the page, outside any React component, so
 * they cannot reach the frontend's own helpers. This context carries the
 * backend URL, the requested path, a translator for the request's language,
 * the visitor's headers, and core's structured data builders, so a fetcher
 * can call its plugin's backend and describe its page to search engines
 * without importing frontend internals or reading environment variables.
 */
import type { ITranslator } from '../localization/ITranslator.js';
import type { IStructuredDataBuilders } from '../ssr/IStructuredDataBuilders.js';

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

    /**
     * Core's Schema.org structured data builders, already bound to `siteUrl`.
     *
     * A plugin depends on core only through its types, so it cannot import
     * the frontend's builders. Build a page's JSON-LD through these rather
     * than writing it by hand, so the page names the site's publisher by the
     * same `@id` as every core page, and shapes its breadcrumb trail and
     * articles the same way. Pass every address in the request's language:
     * `localizeHref(path)` for the page itself, and `localizeHref` for each
     * breadcrumb step.
     *
     * Optional so plugins compiled against older core versions (which did not
     * supply it) still typecheck. When it is absent, leave the block out
     * rather than writing it by hand.
     */
    structuredData?: IStructuredDataBuilders;
}
