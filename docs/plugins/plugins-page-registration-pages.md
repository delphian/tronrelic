# Plugin Page Registration

A plugin declares each routable page twice over, in two files. `src/frontend/pages.ts` holds everything about the page except its component: the path, the SEO fields, and the server fetchers. `src/frontend/frontend.ts` lists the same pages with a React component attached to each. The Next.js catch-all route reads the first to decide whether a path exists, build its `<head>`, and fetch its data, and the browser-side registry reads the second to draw it with the framework-injected `IFrontendPluginContext`.

## Why This Matters

Without the registry, every plugin would fork `app/` routes and import core modules directly — coupling plugins to internal paths, breaking lifecycle gating, and making per-plugin SSR data fetching impossible. The single catch-all (`app/[lang]/(site)/[...slug]/page.tsx`) consults `serverPluginRegistry` filtered by enabled manifests, so disabling a plugin returns 404 server-side without redeployment. Pages must receive the context as a prop because direct `apps/frontend` imports cross workspace boundaries the loader cannot satisfy.

The split into two files exists because of how Next.js builds the browser bundle. It adds every client component it can reach from a server component's imports to that route's first download, including a component wrapped in `next/dynamic`. When the server registry imported `frontend.ts`, every plugin's page components, admin pages included, were sent to every visitor of every page. Keep `pages.ts` free of components, and of any import that leads to one.

## How It Works

`generate:plugins` writes two registries into `src/frontend/components/plugins/`. `pluginPages.generated.ts` imports each plugin's `pages.ts` (or the file its `exports."./frontend/pages"` names), and only the server registry reads it. `plugins.generated.ts` imports each plugin's `frontend.ts` (from `exports."./frontend"`), and only the browser registry reads it; it imports `client-only`, so importing it from a server component fails the build. Both registries load synchronously at module load, so there is no fetch and no loading flash.

On a request, the catch-all calls `getEnabledPluginPageConfig(slug)`, awaits `serverDataFetcher` if the page has one, builds metadata from the SEO fields, and renders `PluginPageHandler` with the plugin id and registered path it resolved. The handler looks up that plugin's page at that path in the browser registry, rather than matching the URL again, and renders it with `{ context, initialData }`. Matching the URL again would let a page missing its component fall through to a neighbouring wildcard page, which would then draw data fetched for a different page.

Write each declaration once, as a named constant in `pages.ts`, and build `frontend.ts` by spreading it and adding the component, so the path the server accepts and the component the browser draws cannot drift apart:

```typescript
// src/frontend/pages.ts — no components, no imports that lead to one
import type { IPluginPageDeclaration, IPluginPages } from '@delphian/tronrelic-types';

export const dashboardPage: IPluginPageDeclaration = {
    path: '/my-dashboard',
    title: 'My Dashboard',
    description: 'Analytics for my feature'
};

export const myPluginPages: IPluginPages = { manifest: myManifest, pages: [dashboardPage] };

// src/frontend/frontend.ts
const MyDashboardPage = dynamic(() => import('./MyDashboardPage').then(m => m.MyDashboardPage));

export const myFrontendPlugin = definePlugin({
    manifest: myManifest,
    pages: [{ ...dashboardPage, component: MyDashboardPage }]
});
```

The generator finds the `pages.ts` export by its shape, a `manifest` plus page lists, so the export may have any name and the individual page constants beside it are ignored.

A plugin with no pages still ships a `pages.ts` with an empty list. Without one, the generator falls back to importing `frontend.ts` on the server, prints a warning naming the plugin, and that plugin's page components ship to every visitor again.

A compiled plugin compiles `pages.ts` with the rest of its frontend and points `exports."./frontend/pages"` at `dist/frontend/pages.js`. The generator refuses a compiled `./frontend` export paired with a TypeScript pages entry, because core stops transpiling a plugin once its frontend is compiled.

## Wildcard Routes

A `path` ending in `/*` (e.g. `'/blog/*'`) registers a wildcard page owning every strictly deeper URL — the mechanism behind per-resource plugin pages like `/blog/my-post`. `/blog/*` matches `/blog/my-post` and `/blog/2026/recap` but never `/blog` itself; register the index page's exact path separately. Exact registrations beat wildcards, and the longest wildcard prefix wins among overlaps. Both `serverDataFetcher` and `serverMetadataFetcher` receive the concrete requested URL as `ctx.path`, so the fetcher derives its route parameter by stripping the declared prefix. Per-URL SEO comes from `serverMetadataFetcher` — see [plugins-seo-and-ssr.md](./plugins-seo-and-ssr.md#servermetadatafetcher-pattern).

## Page Fields

Every field except `component` belongs to `IPluginPageDeclaration` and is written in `pages.ts`. `IPageConfig`, the type `frontend.ts` uses, is that declaration plus `component`.

| Field | Purpose |
|-------|---------|
| `path` | URL route; must match backend menu `url` exactly. A trailing `/*` registers a wildcard route (see [Wildcard Routes](#wildcard-routes)) |
| `component` | React component receiving `{ context, initialData }`. Set in `frontend.ts` only |
| `title`, `description`, `keywords`, `ogImage`, `ogType`, `canonical`, `noindex`, `structuredData` | SEO metadata — see [plugins-seo-and-ssr.md](./plugins-seo-and-ssr.md) |
| `serverDataFetcher` | Async hook returning `initialData` for SSR — see [plugins-seo-and-ssr.md](./plugins-seo-and-ssr.md) |
| `serverMetadataFetcher` | Async hook computing per-URL SEO metadata for wildcard pages; `null` return means the resource does not exist (404 + noindex) — see [plugins-seo-and-ssr.md](./plugins-seo-and-ssr.md#servermetadatafetcher-pattern) |
| `requiresAuth` | Authentication required (declarative; enforce in component) |
| `requiresAdmin` | Admin required (declarative; admin pages auto-enforce — see [plugins-page-registration-admin.md](./plugins-page-registration-admin.md)) |

## Page Component Contract

Pages receive `IFrontendPluginContext` as a prop. Never import from `apps/frontend` — the context provides UI primitives, charts, API client, and WebSocket through DI:

```typescript
'use client';
import type { IFrontendPluginContext } from '@/types';

export function MyDashboardPage({ context }: { context: IFrontendPluginContext }) {
    const { ui } = context;
    return (
        <ui.Card>
            <h1>My Dashboard</h1>
        </ui.Card>
    );
}
```

See [plugins-frontend-context.md](./plugins-frontend-context.md) for the full context API.

## SSR + Live Updates

All public pages must follow the [SSR + Live Updates pattern](../frontend/react/react.md#ssr--live-updates-pattern): pre-fetch via `serverDataFetcher`, initialize `useState(initialData)`, attach WebSocket subscriptions in `useEffect`. Loading spinners are reserved for user-triggered actions (form submission, pagination), not initial render. See [plugins-seo-and-ssr.md](./plugins-seo-and-ssr.md) for the `serverDataFetcher` contract.

## Build and Enable

```bash
npm --prefix src/plugins/trp-my-plugin run build
npm run generate:plugins
npm run dev
# Then in /system/plugins admin UI: Install → Enable
```

The manifest must declare `frontend: true` for pages and `backend: true` for menu registration.

## Troubleshooting

| Symptom | Check |
|---------|-------|
| Page returns 404 | `path` matches menu `url`; the page is declared in `pages.ts`, not only in `frontend.ts`; plugin enabled in `/system/plugins`; `pluginPages.generated.ts` includes the plugin (re-run `npm run generate:plugins`); `manifest.frontend === true` |
| Page returns 200 with an empty body | `pages.ts` declares the path but `frontend.ts` has no page with a component for it; `PluginPageHandler` logs `Plugin '<id>' attaches no component to '<path>'` |
| Component renders blank | Check page accepts `{ context, initialData }`; check browser console for plugin loader errors |
| Build fails with a `client-only` error | A server component imports `plugins.generated.ts` or `pluginRegistry.ts`; read page declarations from `serverPluginRegistry.ts` instead |
| Hydration mismatch | Initialize state from `initialData`, not empty arrays; see [SSR + Live Updates](../frontend/react/react.md#ssr--live-updates-pattern) |

## Reference Files

- `packages/types/src/plugin/IPluginPageDeclaration.ts` — a page without its component, as `pages.ts` declares it
- `packages/types/src/plugin/IPluginPages.ts` — the type of the `pages.ts` export
- `packages/types/src/plugin/IPageConfig.ts` — a declaration plus its component, as `frontend.ts` lists it
- `packages/types/src/plugin/IPlugin.ts` — plugin definition
- `src/frontend/lib/pluginRegistry.ts` — client registry, self-bootstrapped
- `src/frontend/lib/serverPluginRegistry.ts` — server registry filtered by enabled manifests
- `src/frontend/components/plugins/pluginPages.generated.ts` — auto-generated page declarations, read by the server registry
- `src/frontend/components/plugins/plugins.generated.ts` — auto-generated frontend entries with components, read by the client registry
- `src/frontend/app/[lang]/(site)/[...slug]/page.tsx` — catch-all route handler
- `src/frontend/components/PluginPageHandler.tsx` — synchronous client lookup by plugin id and registered path
- `src/frontend/components/PluginPageWithZones.tsx` — server wrapper with widget zones
- `src/plugins/trp-ai-assistant/` — canonical reference implementation
