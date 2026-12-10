# Plugin SEO and Server-Side Rendering

This document covers how plugin pages declare SEO metadata and pre-fetch data server-side so crawlers, social link previewers, and first-time visitors see fully populated content in the initial HTML response — without executing JavaScript.

## Why This Matters

Plugin pages used to render entirely client-side: the catch-all route delegated to a polling client component that waited for the registry to populate, then rendered the plugin component, which fetched its own data in `useEffect`. The initial HTML carried empty `<head>` tags and an empty `<body>`, every visit flashed a loading state, crawlers saw nothing meaningful, and social link previews failed. SEO fields on `IPageConfig` plus an optional `serverDataFetcher` solve both halves: metadata and body content arrive in the SSR response with no JavaScript required.

## How It Works

The catch-all route at `src/frontend/app/[lang]/(site)/[...slug]/page.tsx` is the integration point. During SSR it calls `getEnabledPluginPageConfig(slug)` from the server-side plugin registry, which returns the page's declaration, everything but its component, only if the owning plugin is currently enabled. The SEO fields and fetchers therefore live in the plugin's `src/frontend/pages.ts`, which the server registry reads, and not in `frontend.ts`, which only the browser registry reads. See [plugins-page-registration-pages.md](./plugins-page-registration-pages.md#how-it-works) for why the two files are kept apart. From there:

1. **`generateMetadata`** reads the page config's SEO fields (title, description, keywords, ogImage, ogType, canonical, structuredData, noindex) and composes a Next.js Metadata object via the existing `buildMetadata()` helper. The metadata lands in the `<head>` of the HTML response that crawlers and social scrapers receive — no JavaScript involved.

2. **The page render** awaits the page config's `serverDataFetcher` if present, passing it an `IServerDataContext` containing the backend API URL, the public site URL, the requested path, a translator for the request's language, a link localizer for that language, and core's structured data builders. The fetcher returns JSON-serializable data which the route forwards through `<PluginPageWithZones>` to `<PluginPageHandler>`, which passes it to the plugin component as the `initialData` prop. Errors from `serverDataFetcher` are caught and logged; the page renders without `initialData` rather than 500ing.

3. **The plugin component** is a `'use client'` React component. It receives `initialData` and uses it as the initial state for the data it would otherwise have fetched in `useEffect`. Static structure (headers, forms, descriptive text) renders during the SSR pass automatically because Next.js SSRs client components.

4. **After hydration**, `useEffect` runs as normal. Plugins can subscribe to WebSocket events for live updates, refetch data when client-side context warrants it (e.g., the user's local timezone differs from the SSR machine's), and handle user interactions.

Disabled plugins return `null` from the resolver and the catch-all route calls `notFound()` server-side, so disabled plugin URLs return HTTP 404 with no body — preserving the runtime-disable semantics the admin UI promises.

## SEO Fields Reference

All fields live in `IPluginPageDeclaration` (`packages/types/src/plugin/IPluginPageDeclaration.ts`), declared in `pages.ts`. Every field is optional. If `title` and `description` are both present, the catch-all route emits a full `<head>` populated via `buildMetadata()`. If they're absent, the route emits an empty metadata object and Next.js falls back to the layout-level defaults.

| Field | Purpose |
|-------|---------|
| `title` | `<title>`, `og:title`, `twitter:title` |
| `description` | `<meta description>`, `og:description`, `twitter:description` |
| `keywords` | `<meta name="keywords">` |
| `ogImage` | `og:image`, `twitter:image` (relative paths resolve against siteUrl — see [Plugin-Owned OG Images](#plugin-owned-og-images)) |
| `ogImageWidth` / `ogImageHeight` | `og:image:width` / `og:image:height`. Emitted only when **both** are set. Set them only for an image whose real size you know — a fixed asset, or a resized derivative whose output dimensions the resizer reported. A crawler lays the card out from these before the bytes arrive, so a wrong value mis-renders or drops the preview; omitting them makes the crawler measure the file, which is always correct. |
| `ogType` | `og:type` — defaults to `'website'`, use `'article'` for time-stamped content |
| `canonical` | Override the canonical URL (defaults to the page's `path`) |
| `noindex` | Adds `<meta name="robots" content="noindex,nofollow">` for admin pages |
| `structuredData` | Schema.org JSON-LD object injected as `<script type="application/ld+json">` |

## serverDataFetcher Pattern

`serverDataFetcher` is an optional async function on a page declaration in `pages.ts` that runs during SSR. Its return value becomes the `initialData` prop on the plugin component.

```typescript
serverDataFetcher?: (ctx: IServerDataContext) => Promise<unknown>;
```

`IServerDataContext` exposes the values plugins need for backend fetches:

| Field | Description |
|-------|-------------|
| `apiBaseUrl` | Backend API base URL with `/api` suffix (Docker-internal in containers, localhost otherwise) |
| `siteUrl` | Public site URL from runtime config |
| `path` | The concrete URL being rendered (e.g. `/blog/my-post`) — essential for wildcard pages, whose registered path (`/blog/*`) doesn't identify the resource |
| `translator` | An `ITranslator` for the language the request was routed to, with keys scoped to your plugin id — the same namespace `context.useTranslation()` uses. See [Translating Metadata](#translating-metadata) |
| `localizeHref` | Turns an on-site link such as `/` into the address of its target in the request's language, but only where that target is published in it, so a link never points at a translated address that returns 404. The server-side counterpart of `context.useLocalizedHref()`. See [Translating Metadata](#translating-metadata) |
| `forwardedHeaders` | The visitor's headers: the address chain, the Cloudflare location headers (`cf-ipcountry`, `x-client-region`, `cf-ray`), the user agent, and the other browser headers the frontend forwards. Never cookies. Leave them off a cached fetch, which Next keys by its headers. See [Forwarding the Visitor's Headers](#forwarding-the-visitors-headers) |
| `fetchBackend` | `fetchBackend(path, init?)` fetches `apiBaseUrl + path` with `forwardedHeaders` attached, so the backend route sees the visitor as if the browser had called it |
| `structuredData` | Core's JSON-LD builders (`IStructuredDataBuilders`), bound to `siteUrl`, for breadcrumbs, the publisher reference, articles, article lists, and tool pages. See [Building Structured Data](#building-structured-data) |

The returned data **must be JSON-serializable** because it crosses the React Server Components boundary. Functions, class instances, Maps, Sets, and component references will fail. Stick to plain objects, arrays, strings, numbers, booleans, and `null`.

### Forwarding the Visitor's Headers

A fetcher runs inside the frontend container, so its request reaches the backend from that container's address and without the browser's headers. A backend route that rate-limits per IP then counts every visitor as one client: one person loading the page quickly can use up the limit, and the page breaks for everyone else, which happened to the trp-files upload-link page. A route that decides from the visitor's location, such as one asking the `'sanctions'` service, sees no country at all.

Call the backend through `ctx.fetchBackend`, which attaches the visitor's headers, so the backend resolves `req.ip` to the visitor and reads the same Cloudflare headers the browser's own request would carry:

```typescript
const response = ctx.fetchBackend
    ? await ctx.fetchBackend('/plugins/my-plugin/data', { cache: 'no-store' })
    : await fetch(`${ctx.apiBaseUrl}/plugins/my-plugin/data`, { cache: 'no-store', headers: { ...ctx.forwardedHeaders } });
```

Use plain `fetch` without the headers for a read that asks Next to cache the response, meaning one that sets `next: { revalidate }` or `cache: 'force-cache'`. Next includes the request headers in its data cache key, so per-visitor headers give every visitor a cache entry of their own: one shared read becomes one backend call per visitor, and the number of cache entries grows with the number of visitors. A response that is the same for everyone does not need the visitor anyway, and a route serving one usually does not limit per IP — `trp-relics` exempts its server-rendered list fetch from its own limiter for that reason.

A backend route whose response now depends on the visitor must not send `Cache-Control: public`, or a shared cache between the browser and the backend can serve one visitor's answer to another.

Both fields are optional because an older core does not supply them; the fallback above works on both.

## serverMetadataFetcher Pattern

Static SEO fields describe a page fixed at registration time. A wildcard page renders a different resource per URL, so its `<head>` must be computed per request. The optional `serverMetadataFetcher` runs during SSR before rendering; its returned fields (same shape as the static SEO fields, `IPluginPageMetadata`) override the static ones field by field.

```typescript
serverMetadataFetcher?: (ctx: IServerDataContext) => Promise<IPluginPageMetadata | null>;
```

The return value carries a contract with teeth: return `null` **only** when the backend authoritatively reported the resource absent (HTTP 404) — the catch-all then emits noindex metadata and renders a 404. Throw on transient failures instead, so a brief backend outage never serves 404s to crawlers. The route catches the error and falls back to the static fields when they include both `title` and `description`. When they do not, as on a wildcard page that leaves its metadata to the fetcher, the request fails with HTTP 500 rather than going out with the home page's title, description, and no canonical link. Crawlers retry a 500 later and keep the version they already indexed. The check is in `src/frontend/lib/hasStaticMetadataFallback.ts`, and the 500 holds only because nothing above the catch-all route renders a Suspense fallback, which would send a 200 before the error. The catch-all invokes the fetcher once per request (shared between `generateMetadata` and the body via `React.cache()`), so a fetcher and a `serverDataFetcher` hitting the same URL cost one backend call under Next's fetch dedupe.

### Redirecting a Moved Resource

A wildcard page's resource can move, as a blog post does when an admin changes its slug. Without a redirect, every search result and shared link to the old address returns 404. A plugin page cannot send a redirect itself, because the catch-all route owns the response, so the fetcher returns `{ redirect: '/blog/new-slug' }` and core sends the visitor there before `serverDataFetcher` runs.

Give the unprefixed English path. Core adds the request's language prefix, so `/zh/blog/old-slug` goes to `/zh/blog/new-slug`. The redirect is temporary (HTTP 307), matching a renamed CMS page, because browsers cache a permanent redirect with no expiry and renaming a resource back to an old address would then send those visitors around a loop. Core ignores and logs a target that is not a path on this site, meaning one that does not start with a single `/`, and a target equal to the page being rendered. The check lives in `src/frontend/lib/resolvePluginRedirectPath.ts`.

Keep the list of old addresses on the backend and answer the fetcher's read of an old address with the resource's current one. `trp-blog` is the reference: its store records a post's previous slugs when a slug change is approved, and `GET /posts/:slug` answers an old slug with `movedTo`.

## Translating Metadata

The static SEO fields on a page declaration are plain strings fixed when the plugin registers its pages, so they are never translated. A page published in another language on `/system/localization` would otherwise send search engines an English `<title>`, description, and JSON-LD from its `/zh/...` address while its body is in Chinese.

A fetcher cannot call `context.useTranslation()`, because it runs outside any React component. It receives the same translator on `ctx.translator` instead. Return the title, description, and `structuredData` from `serverMetadataFetcher`, built with `ctx.translator.t`. Use the same keys the page body uses for any text both show, such as FAQ answers declared as `FAQPage` markup, so the markup matches the visible text in every language. Keys used only in metadata are reported to `/system/localization` like any other key, the first time a server renders them.

Keep the static fields as the English fallback the route uses if the fetcher throws; without a static `title` and `description`, a failed fetch fails the request instead. Build both from one function so the English wording lives in one place, and do not let a failed backend request throw away the translated title: catch it inside the fetcher when the page can still describe itself without the data. `trp-resource-markets` is the reference, in `src/frontend/pages.ts` and `buildMarketsPageSeo.ts`.

```typescript
serverMetadataFetcher: async (ctx) => {
    const { t } = ctx.translator;
    return {
        title: t('meta.title', 'Best TRON Energy Rental 2026 — Cheapest Prices | TronRelic'),
        description: t('meta.description', 'See which TRON energy provider is cheapest right now.')
    };
}
```

A link inside that metadata, such as the Home step of a `BreadcrumbList`, goes through `ctx.localizeHref` rather than having the language prefix added by hand. Your page being published in a language does not mean the page it links to is: `/zh` returns 404 unless `/` is published in Chinese on `/system/localization`. `ctx.localizeHref('/')` returns `/zh` when it is and `/` otherwise. The field is optional because an older core does not supply it, so write `ctx.localizeHref?.('/') ?? '/'`. `trp-blog` is the reference, in the breadcrumb trails of `src/frontend/pages.ts`.

## Building Structured Data

Core writes its own JSON-LD through shared builders, so every block names the site's publisher by one `@id`, `<siteUrl>/#organization`, which the root layout declares once, and writes each address the way the canonical link does. A plugin cannot import those builders, because it depends on core only through the types package, so it receives them already bound to the site URL on `ctx.structuredData`. Use them rather than writing these blocks by hand. A block that names its publisher differently is read by search engines as a second organization.

| Builder | Returns |
|---------|---------|
| `breadcrumb(items)` | A `BreadcrumbList`, or `null` for a trail of fewer than two steps. A step's `url` may be a path, which is made absolute against the site URL |
| `publisher()` | The `Organization` reference to set as `publisher` or `author` inside a block you write yourself |
| `article(input)` | An `Article`, with the publisher and `mainEntityOfPage` set |
| `articleList(items)` | An `ItemList` of articles, numbered from one |
| `webApplication(input)` | A `WebApplication` for a tool page, with the publisher set and no `offers` |

The builders exist only inside a fetcher, so JSON-LD built with them is returned as `structuredData` from `serverMetadataFetcher`, not set in the static `structuredData` field. Pass every address in the request's language: `ctx.path` has no language prefix, so give the page's own address as `ctx.localizeHref(ctx.path)`. Write a block no builder covers, such as `FAQPage` or `DiscussionForumPosting`, yourself, with `publisher()` as its publisher. To add a field a builder leaves out, such as `offers` on a free tool, or to narrow its `@type` to a subtype, such as `BlogPosting` for an `Article`, spread the builder's result. To return several blocks, place them in one `@graph` array, as `trp-blog` does.

```typescript
serverMetadataFetcher: async (ctx) => {
    const { t } = ctx.translator;
    const localize = ctx.localizeHref ?? ((href: string) => href);
    const breadcrumb = ctx.structuredData?.breadcrumb([
        { name: t('crumb.home', 'Home'), url: localize('/') },
        { name: t('meta.title', 'Energy Calculator'), url: localize(ctx.path ?? '/energy') }
    ]);
    return {
        title: t('meta.title', 'Energy Calculator'),
        description: t('meta.description', 'Work out what a transfer costs in energy.'),
        ...(breadcrumb ? { structuredData: breadcrumb } : {})
    };
}
```

The field is optional because an older core does not supply it. When it is absent, leave the block out rather than writing it by hand.

## Declaring Pages for the Sitemap

Registering a page does not put it in `sitemap.xml`. Core lists only the routes it serves itself and published CMS pages. A plugin's URLs are under the plugin's authority, so core never names or guesses them, and a plugin that wants a page in the sitemap declares it through the `http.sitemapEntries` hook. A plugin that declares nothing is left out of the sitemap. Core used to guess `/{plugin-id}` for every enabled plugin, and because most plugins serve their pages elsewhere, the sitemap ended up listing URLs that returned 404 or redirected.

Register the handler in the plugin's backend `init()`. Declare the public landing page, plus any per-resource pages you want crawled, such as each blog post. Leave out admin pages, `noindex` pages, and anything under `/system`. Give the unprefixed English path only, because core adds an entry for each language the path is published in. Set `lastModified` only when you have a real modification time, never the time the sitemap was generated, because Google stops trusting `<lastmod>` across the whole sitemap once some of the dates are wrong. Read the path from the same constant the page config uses, so the sitemap cannot drift from the route. The loader removes the handler on `disable()`, so a disabled plugin's pages drop out of the sitemap on their own.

```typescript
context.hooks.register(
    context.hooks.HOOKS.http.sitemapEntries,
    async (_ctx, entries) => [
        ...entries,
        { path: MY_PAGE_PATH, changeFrequency: 'daily', priority: 0.7 }
    ]
);
```

`trp-blog` is the reference: it declares `/blog`, its archive, and every published post. `trp-forum` declares only its main board and leaves individual post permalinks out on purpose. See [system-hooks.md](../system/system-hooks.md) for how the hook system works.

## Canonical Example: bazi-fortune

The bazi-fortune plugin demonstrates both halves of the pattern. See `src/plugins/trp-bazi-fortune/src/frontend/pages.ts` for the page declaration, `frontend.ts` for where the component is attached, and `src/plugins/trp-bazi-fortune/src/frontend/BaziPage.tsx` for the component.

The page declaration includes static SEO metadata (title, description, keywords, ogType), a `serverMetadataFetcher` that returns only `structuredData`, built from `ctx.structuredData.webApplication` with the category and free offer spread on top, and a `serverDataFetcher` that fetches today's day pillar from the bazi backend endpoint:

```typescript
serverDataFetcher: async (ctx) => {
    const now = new Date();
    const date = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}-${String(now.getUTCDate()).padStart(2, '0')}`;
    const url = `${ctx.apiBaseUrl}/plugins/bazi-fortune/day-pillar?date=${date}`;
    const response = await fetch(url, { next: { revalidate: 60 } });
    if (!response.ok) {
        return null;
    }
    const data = await response.json();
    return { dayPillar: data.dayPillar, date };
}
```

The component initializes its day-pillar state from `initialData` instead of fetching in `useEffect`:

```typescript
const ssrData = initialData as IBaziInitialData | undefined;
const [dayPillar, setDayPillar] = useState<ISexagenaryPair | null>(ssrData?.dayPillar ?? null);
```

A client `useEffect` still runs after hydration, but it short-circuits when the SSR date matches the user's local date — only re-fetching when the user is in a forward timezone past UTC midnight where "today" means a different day pillar:

```typescript
useEffect(() => {
    const localDate = getLocalDateString();
    if (ssrData && ssrData.date === localDate) {
        return;  // SSR data is correct for this user
    }
    // ... fetch with localDate
}, [api, ssrData]);
```

The user-triggered fetch (entering a wallet address and clicking "Read Fortune") stays client-only — it doesn't belong in `serverDataFetcher` because it depends on user input, not on what should appear in the initial HTML.

## Plugin-Owned OG Images

OG images, manifest icons, and any other static assets that external consumers cache long-term need stable, unfingerprinted URLs. Webpack-imported assets (the `src/frontend/assets/` convention) get hashed paths that change every build, which breaks social previews already cached by Facebook, Twitter, Discord, and Slack for weeks at a time. The plugin static asset convention solves this without coupling the asset to the core frontend's `public/` directory.

Drop static files in `src/plugins/trp-<plugin-id>/src/frontend/public/`. The frontend plugin registry generator (`scripts/generate-frontend-plugin-registry.mjs`) mirrors that directory into `src/frontend/public/plugins/<plugin-id>/` before every dev startup and every production build, so Next.js's static file server picks the files up automatically. Reference the deployed path as `/plugins/<plugin-id>/<file>` from a page declaration's `ogImage`, page components, or anywhere else in the plugin. The destination directory is git-ignored because it is a build artifact reproducible from the plugin sources.

The bazi-fortune plugin demonstrates the pattern. The 1200×630 OG image lives at `src/plugins/trp-bazi-fortune/src/frontend/public/og-bazi-fortune.jpg` and is referenced from the page declaration:

```typescript
ogImage: '/plugins/bazi-fortune/og-bazi-fortune.jpg',
```

After adding or replacing assets, run `npm run generate:plugins` (or restart `npm run dev`, which calls the generator on startup) so the destination directory is refreshed. Removed and renamed plugins clean up automatically because the destination is wiped at the start of each generator run.

## Common Pitfalls

**Non-serializable data.** If `serverDataFetcher` returns a `Date`, `Map`, or class instance, the React Server Components serialization step throws. Convert to ISO strings, plain arrays, and plain objects before returning.

**Timezone-sensitive content.** The server has no concept of "the user's timezone." If your data depends on the user's local date (like bazi's day pillar), include the SSR-side date in `initialData` so the client `useEffect` can detect a mismatch and re-fetch only when needed. Don't unconditionally re-fetch — that defeats the purpose.

**Loading states for SSR data.** Don't render a `<Skeleton>` or "Loading..." placeholder for data that arrived via `initialData`. Initialize state directly: `useState(initialData?.field ?? null)`. The skeleton only makes sense if `initialData` is `undefined` AND the component is still trying to fetch.

**Forgetting `noindex` on admin pages.** Plugin admin/settings pages should set `noindex: true` so search engines don't index them. Public pages don't need this.

**Importing frontend internals from `serverDataFetcher`.** The page declaration lives in the plugin workspace, which can't import from `apps/frontend`. Use the `IServerDataContext` parameter for URLs, and `ctx.structuredData` for JSON-LD, instead of importing helpers directly.

**Importing a component into `pages.ts`.** The server registry imports `pages.ts`, and Next.js sends every client component reachable from it to every visitor of every page, even one wrapped in `next/dynamic`. Keep `pages.ts` to page declarations, fetchers, and helpers that import no component, directly or through another file such as a barrel `index.ts`. A helper both the fetcher and the page body need belongs in its own file that both import.

## Pre-Implementation Checklist

Before adding SEO and SSR to a plugin page, verify:

- [ ] `title` and `description` are populated with crawler-friendly copy
- [ ] `keywords` reflect terms users would actually search
- [ ] `ogType` is set explicitly (`'website'` or `'article'`)
- [ ] `structuredData` includes a Schema.org `@type` appropriate for the page, built through `ctx.structuredData` wherever a builder covers the block
- [ ] Admin pages have `noindex: true`
- [ ] Each public page meant to be crawled is declared through the `http.sitemapEntries` hook in the backend `init()`
- [ ] A page published in other languages returns its title, description, and `structuredData` from `serverMetadataFetcher`, built with `ctx.translator.t`
- [ ] A wildcard page whose resources can change address returns `redirect` from `serverMetadataFetcher` for an old address, rather than a 404
- [ ] If the page needs pre-fetched data, `serverDataFetcher` returns JSON-serializable values
- [ ] The plugin component accepts `initialData` and initializes state from it
- [ ] Client-side `useEffect` only re-fetches when context warrants (timezone, user input, live updates)
- [ ] No `<Skeleton>` or loading state for data that arrives via `initialData`
- [ ] Tested with `curl <URL>` to confirm metadata and content appear in initial HTML

## Further Reading

**Plugin documentation:**
- [plugins-page-registration.md](./plugins-page-registration.md) — Page registration, menu items, and admin pages
- [plugins-frontend-context.md](./plugins-frontend-context.md) — Plugin context injection and UI components
- [plugins-system-architecture.md](./plugins-system-architecture.md) — Plugin loader, lifecycle hooks, and runtime flow

**Frontend documentation:**
- [react.md](../frontend/react/react.md#ssr--live-updates-pattern) — Complete SSR + Live Updates pattern guide for core components
- [ui-ssr-hydration.md](../frontend/ui/ui-ssr-hydration.md) — Hydration error prevention and `ClientTime` component
