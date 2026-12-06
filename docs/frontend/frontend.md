# Frontend Overview

TronRelic's frontend is a Next.js 16 application using the App Router, built and served with webpack rather than Turbopack because `next.config.mjs` customizes webpack. Code is organized by domain module under `src/frontend/modules/`. Every public-facing component is rendered on the server with real data (server-side rendering, or SSR) and then hydrates in the browser to take over live updates. All styling flows through SCSS Modules backed by a three-layer design token system, which [ui.md](./ui/ui.md) covers.

## Why These Patterns Matter

Treat the rules below as requirements. Each one replaced an approach that caused a production problem, such as client-side loading spinners, component files scattered across the tree, or page structure assembled from `<div>` elements carrying utility classes, and going back to that approach tends to bring the problem back.

## Project-Specific Rules

### SSR + Live Updates Is Mandatory

Every public-facing component must render fully on the server with real data, then hydrate to receive live updates. The server component fetches the data and passes it down as a prop. The client component initializes its state from that prop with `useState(initialData)` and attaches its WebSocket subscriptions inside `useEffect`, which runs only after hydration.

Never initialize state as `useState([])` and fetch the data when the component mounts. That breaks hydration, because the server sent HTML containing content while the client's first render produces nothing, and it brings back the loading flash this pattern exists to remove. Loading states are acceptable only for actions the user triggered, for pagination, for search, and for secondary data — never for the main content of a first render. See [react.md](./react/react.md#ssr--live-updates-pattern).

### Pages Live Under the `[lang]` Segment

Every route lives in `app/[lang]/`, and a new page goes inside `app/[lang]/(site)/`, whose layout returns 404 for any request the middleware did not route. The middleware serves `/markets` as English and `/zh/markets` as Chinese only when that language is enabled and the route is published in it on `/system/localization`.

Write visitor-facing text through the translation function, with the English at the call site: `const { t } = useTranslation()` in core components, `context.useTranslation()` in plugins, then `t('markets.title', 'Energy Markets')`. Pass the request's language to `buildMetadata`, and render an on-site link built from a stored URL as `href={localize(url)}` with `localize` from `useLocalizedHref()`, so a translated page names its own canonical URL and keeps the visitor in their language. The [Localization README](../../src/backend/modules/localization/README.md#translating-text-in-code) covers translating in `generateMetadata`, getting the language there, and localizing links from server components.

### Code Goes in `modules/`, Not `features/`

New frontend code belongs in `src/frontend/modules/<name>/`, with everything related kept together: `components/`, `hooks/`, `api/`, `lib/`, `types/`, `slice.ts`, and `index.ts`. The older `features/` directory still holds page-specific code written before this convention. Treat it as read-only for the features already there, and do not add new work to it.

Before building anything, list `src/frontend/modules/` and search for an existing component. The modules already cover user identity, menus, address labeling, and scheduler monitoring, among others, and rebuilding something that already exists is a common and expensive mistake. See [frontend-architecture.md](./frontend-architecture.md).

### Layout and Styling Use Components and Tokens

Build page structure from the layout components in `components/layout/` (`<Page>`, `<PageHeader>`, `<Stack>`, `<Grid>`, `<Section>`) and visual elements from the UI primitives such as `<Button>` and `<Badge>`, rather than from `<div>` elements carrying utility classes. Style a component in a colocated `.module.scss` file that references design tokens rather than hardcoded values, and size it with container queries rather than viewport media queries. The props, the token reference, and the naming rules are in [ui.md](./ui/ui.md).

### Admin Page Tab Rows Use the Menu Submenu Pattern

The row of tabs inside a core or module admin page, such as `/system/account-history`, must be built as a menu, using the approach the menu module calls the **Submenu Pattern**: each tab is a node in a menu namespace of its own, rendered by the shared menu component rather than by markup written for that one page. Do not use a hand-rolled array of `<button>` elements, a `.segmented-control` strip, or a per-page `styles.tab` row for this surface.

Render the page in `<AdminPage>` (plugins: `context.layout.AdminPage`) with the tab row and the active panel as its children. Register each tab as a node in the page's own in-memory menu namespace, and render that namespace with `MenuNavClient` in submenu mode (plugins: `context.layout.SubMenu`). The row then gets per-user visibility, ordering, and live refresh from the menu module, and a plugin can add a tab of its own. The reference implementation is `/system/account-history`, and the props and wiring are in [Submenu Pattern](../../src/backend/modules/menu/README.md#submenu-pattern-namespaced-tab-rows).

### A Component That Owns Schedules or Storage Surfaces Them

A module or plugin that registers a scheduler job, owns a MongoDB collection, or owns a ClickHouse table must surface each of those on its own admin page, as a **Schedules** tab, a **Database** tab, or both. Every module or plugin with an admin page must also offer a **Logs** tab, because every component writes log entries. Without those tabs an operator diagnosing the component has to leave for `/system/scheduler`, `/system/database`, or `/system/logs` and pick the component's rows out of the whole deployment's inventory.

Do not write a panel for this. Use the four core components below, each scoped by a prop the backend applies server-side, so a scoped page never receives another component's rows. Core and module pages import them from `modules/scheduler`, `modules/database`, and `modules/logs`, and plugins take them from `context.system`. Register each tab as a node in the page's menu namespace, following the rule above.

| Tab | Component | Scope it with |
|-----|-----------|---------------|
| Schedules | `SchedulerMonitor` | `jobFilter` — a predicate testing your job-name prefix rather than a fixed list of names, so a job registered later appears with no UI change |
| Database, MongoDB | `CollectionBrowser` | `prefix` — `module_<id>_` for a module, `plugin_<id>_` for a plugin |
| Database, ClickHouse | `ClickHouseTableBrowser` | `pluginId` for a plugin; `tables`, the exact table names, for a module, because module tables share no naming prefix. Read-only by design; set `hideWhenEmpty` when the component may store nothing there |
| Logs | `SystemLogsMonitor` | `service` — `tronrelic:<id>` for a module, `plugin:<id>` for a plugin |

Entries reach the Logs tab only when they are filed under that service name. [system-logging.md](../system/system-logging.md#plugin-logger-scoping) explains which logger bindings produce it, and [system-scheduler-operations.md](../system/system-scheduler-operations.md) explains why a module passes its logger to `scheduler.register`. A module's key-value pairs fall outside its prefix; see [system-database.md](../system/system-database.md#key-value-storage).

Reference implementations: `/system/address-tags` for a module, and the `trp-onchain-typologies` workbench page for a plugin. For the props, see [component-scheduler-monitor.md](./react/component-scheduler-monitor.md) and, for the plugin-facing versions, [plugins-frontend-context.md](../plugins/plugins-frontend-context.md#admin-surfaces-contextsystem).

### Modules Export Through `index.ts`

Every module exposes its public API through an `index.ts` that re-exports the pieces other code is allowed to use. Import from the module root, never from a path inside it.

```typescript
// Good — uses public API
import { WalletButton, useAuthSession } from '../../../modules/user';

// Bad — bypasses public API, couples to internal structure
import { WalletButton } from '../../../modules/user/components/WalletButton/WalletButton';
```

### Providers Compose in One Place

Every provider that cuts across the application, such as Redux, `SessionProvider`, `ToastProvider`, `ModalProvider`, and `FrontendPluginContextProvider`, is composed in `src/frontend/app/providers.tsx`, in the order each depends on the ones outside it. Consume them through their hooks (`useToast`, `useModal`, `useDispatch`), and do not introduce a new global provider without adding it to that file. Keep `<ToastViewport />` and `<ModalViewport />` as the last children inside every provider, so a toast or dialog body can reach every provider that cuts across the application. `MenuSeedProvider` is the one exception, because it wraps only the page: a dialog that reads a menu tree fetches it in the browser instead of reading the server seed. The current order and the reason for the viewports are in [react.md](./react/react.md#provider-composition).

### Never Read `process.env.*` Directly

Server code fetches from the backend through `getServerSideApiUrlWithPath()` in `lib/api-url.ts`, which returns the internal `SITE_BACKEND` address, and reads `siteUrl` from `getServerConfig()` in `lib/serverConfig.ts`. Never fetch through `getServerConfig().apiUrl` on the server, because it is the public address. Client code calls `getRuntimeConfig()` in `lib/runtimeConfig.ts`. `NEXT_PUBLIC_*` variables are forbidden, because Next.js substitutes them into the bundle at build time, which freezes one domain into what is meant to be a single image deployable anywhere. See [frontend-architecture-runtime-config.md](./frontend-architecture-runtime-config.md).

### Timestamps Render Through `<ClientTime>`

Calling `new Date().toLocaleString()` during render returns UTC on the server, where the container has no user timezone, and local time in the browser. The two disagree, and hydration fails. Use the `<ClientTime>` component for anything timezone-sensitive. See [ui-ssr-hydration.md](./ui/ui-ssr-hydration.md).

## Pre-Ship Checklist

Before committing a UI component or a plugin page:

- [ ] Server component fetches the initial data; the client receives it as a prop and calls `useState(initialData)`, so there is no loading flash on first render
- [ ] Lives in `src/frontend/modules/<name>/` or in a plugin, with its public surface exported through `index.ts` and consumers importing from the module root
- [ ] No `window`, `document`, or `localStorage` access happens in the render body — only inside `useEffect`
- [ ] Server fetches use `getServerSideApiUrlWithPath()` and browser code uses `getRuntimeConfig()`, never `process.env.*` or a `NEXT_PUBLIC_*` variable
- [ ] Admin tab rows use the menu Submenu Pattern with `MenuNavClient` and a menu namespace, not a hand-rolled strip
- [ ] A component owning scheduler jobs or storage has Schedules and Database tabs on its admin page, and every component with an admin page has a Logs tab, each built from the core components scoped to it
- [ ] Passes the [UI checklist](./ui/ui.md#pre-ship-checklist): layout components, design tokens, container queries, icons and accessibility, `<ClientTime>`, and testing in a slideout, a modal, and at mobile width

## Further Reading

| Document | Covers |
|----------|--------|
| [frontend-architecture.md](./frontend-architecture.md) | Index linking the architecture documents below |
| [frontend-architecture-modules.md](./frontend-architecture-modules.md) | Choosing between modules and features, module layout, public API barrels, thin route wrappers |
| [frontend-architecture-runtime-config.md](./frontend-architecture-runtime-config.md) | Which helper supplies backend URLs on the server and in the browser, environment variables, why `NEXT_PUBLIC_*` is forbidden |
| [react.md](./react/react.md) | Implementing SSR + Live Updates, providers, hooks, server versus client components, hydration |
| [ui.md](./ui/ui.md) | Layout components, design tokens, SCSS Modules, container queries, and links to each styling detail document |
| [react/component-icon-picker-modal.md](./react/component-icon-picker-modal.md) | `IconPickerModal` and its `ModalProvider` integration |

**Related topics:**

- [plugins.md](../plugins/plugins.md) — the plugin system, which is separate from modules and features
- [plugins-frontend-context.md](../plugins/plugins-frontend-context.md) — what plugins receive: API client, WebSocket client, charts
- [documentation.md](../documentation.md) — documentation standards and writing style
