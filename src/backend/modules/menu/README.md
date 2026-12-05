# Menu Module

Owns hierarchical navigation: multiple independent menu trees (namespaces), event-driven validation, per-user visibility gating, and real-time refetch signals. The in-memory tree makes every read instant; MongoDB persists only what must survive a restart.

## Agent Quick Surface

| Surface | Value |
|---------|-------|
| Module id | `menu` |
| Module class | `src/backend/modules/menu/MenuModule.ts` |
| Service registry name | `'menu'` → `IMenuService` (also direct DI: `menuService` on module deps, `context.menuService` on plugins) |
| Admin page | `/system/menu` (menu item `Menu`, order 50, under the System container). Submenu Pattern tab row in the `menu` namespace, in this order: **Items** and **Configuration** (both edit the namespace picked in the toolbar above them), **Database** (core `CollectionBrowser` scoped to `menu_`, edits off), **Logs** (core `SystemLogsMonitor` scoped to `tronrelic:menu`). Server entry `page.tsx`, client shell `MenuAdminClient.tsx` |
| Log service | `tronrelic:menu` — `MenuModule` logs through `logger.child({ module: 'menu' })` and passes that logger to `MenuService.setDependencies`, so node and namespace-config changes land on the Logs tab |
| Mounted routes | `/api/menu/*` (public reads + `requireAdmin` mutations) |
| Types package | `@delphian/tronrelic-types` → `IMenuService`, `IMenuNode`, `IMenuTree`, `IMenuNodeAdminView`, `IMenuEvent`, `IMenuNamespaceConfig`, `IMenuViewer` |
| Collections | `menu_nodes`, `menu_node_overrides`, `menu_namespace_config` (legacy-unprefixed; predate the `module_*` convention) |
| WebSocket events | `menu:update` (refetch signal), `menu:namespace-config:update` |
| System container | `MAIN_SYSTEM_CONTAINER_ID = '000000000000000000000001'` (exported from `constants.ts` / module index) |
| Bootstrap order | `MenuModule.init()` runs before all other feature modules so they can register menu items during their `run()` |

## Source Map

| Path | Responsibility |
|------|----------------|
| `MenuModule.ts` | Two-phase lifecycle; seeds System container, registers `'menu'`, registers the `/system/menu` tab row, mounts `/api/menu` |
| `services/menu.service.ts` | `MenuService` singleton (`setDependencies`/`getInstance`); tree cache, events, gating, overrides, WS broadcasts |
| `api/menu.controller.ts` | Zod-validated request handlers; resolves `IMenuViewer` from `req.authSession` for gated reads |
| `constants.ts` | `MAIN_SYSTEM_CONTAINER_ID`; `ADMIN_NAMESPACES` (empty typed extension point for namespace-level suppression) |
| `database/IMenuNodeDocument.ts` | `menu_nodes` document (persisted nodes only) |
| `database/IMenuNodeOverrideDocument.ts` | `menu_node_overrides` document, keyed `(namespace, url)` |
| `database/IMenuNamespaceConfigDocument.ts` | `menu_namespace_config` document, keyed `namespace` |
| `migrations/` | `002`–`005`: dropped obsolete collections, gating fields, `system`→`main` namespace merge |

## Service Contract: `'menu'` → `IMenuService`

| Method | Purpose |
|--------|---------|
| `initialize()` | Load `menu_nodes`, build in-memory tree, seed default Home node if empty, emit `init` → `ready` → `loaded`. Idempotent |
| `subscribe(eventType, callback)` | Register an event subscriber (see [Events](#events)) |
| `create(nodeData, persist=false)` | Create a node; auto-derives URL for container nodes; forces `requiresAdmin` under the System container |
| `update(id, updates)` | Update a node (concrete `MenuService` takes trailing `persist=false`; memory-only nodes get overrides saved instead) |
| `delete(id)` | Delete a node (concrete trailing `persist=false`). **Does not cascade** — children orphan unless a `before:delete` subscriber handles them |
| `getTree(namespace='main')` | Full unfiltered tree (`{ roots, all, generatedAt }`) from memory |
| `getTreeAdminView(namespace)` | Unfiltered tree projected to `IMenuNodeAdminView` with `origin` tag; caller must be admin |
| `getTreeForUser(namespace, viewer)` | Tree filtered by `requiresGroups`/`requiresAdmin` against the viewer; `undefined` viewer = anonymous |
| `getChildrenForUser(parentId, namespace, viewer)` | Viewer-filtered children, sorted by order |
| `getChildren(parentId, namespace)` | Unfiltered children, sorted by order |
| `getNode(id)` | One node from memory, or undefined |
| `getNamespaces()` | All namespace ids in use |
| `getNamespaceConfig(namespace)` | Rendering config (`overflow`, `icons`, `layout`, `styling`), defaults if unset |
| `setNamespaceConfig(namespace, config)` | Merge-update config; broadcasts `menu:namespace-config:update` |
| `deleteNamespaceConfig(namespace)` | Reset config to defaults; broadcasts |

The interface exposes `persist` only on `create`; the concrete `MenuService` (what DI and the registry both hand out) accepts it on `update`/`delete` too, and the admin controller passes `true` for all three.

## Events

Subscribers run in registration order. `before:*` handlers can halt the operation (`event.validation.continue = false`, optional `event.validation.error`); `after:*` cannot. Only create/update/delete emit — the `reorder`/`move` members of `MenuEventType` are declared but never fired. Lifecycle events (`init`, `ready`, `loaded`) fire during `initialize()` and are **not** broadcast over WebSocket (no clients are connected during startup).

| Event | Can halt | Fired |
|-------|----------|-------|
| `before:create` / `after:create` | Yes / No | Around node creation |
| `before:update` / `after:update` | Yes / No | Around node update (previous state on `event.previousNode`) |
| `before:delete` / `after:delete` | Yes / No | Around node deletion |
| `init`, `ready`, `loaded` | No | Service startup; plugins register nodes on `ready` |

```typescript
menuService.subscribe('before:create', async (event) => {
    if (!event.node.label.match(/^[A-Z]/)) {
        event.validation.continue = false;
        event.validation.error = 'Label must start with capital letter';
    }
});
```

## REST Endpoints

Reads are public — the frontend chrome fetches without a token; per-user gating is applied from the Better Auth session (`attachAuthSession` → `req.authSession`). `/manage` and all mutations chain a per-IP rate limiter then `requireAdmin` (Better Auth admin session or `ADMIN_API_TOKEN`). See [system-api.md](../../../../docs/system/system-api.md).

| Method | Path | Auth | Purpose |
|--------|------|------|---------|
| GET | `/api/menu` | Public | Viewer-filtered navigation tree; disabled and hidden nodes are removed with their descendants. Query: `namespace` (default `main`). Returns `{ success, tree: { roots, all } }` |
| GET | `/api/menu/resolve` | Public | Resolve `url` to a container node + enabled children (category landing pages). Query: `url` (required), `namespace`. Ignores `hidden`. Admins bypass gating; 404 when node or children absent |
| GET | `/api/menu/namespaces` | Public | All namespace ids |
| GET | `/api/menu/namespace/:namespace/config` | Public | `IMenuNamespaceConfig` (defaults if unset) |
| GET | `/api/menu/manage` | `requireAdmin` | Origin-tagged full tree incl. disabled/gated rows (admin UI only) |
| POST | `/api/menu` | `requireAdmin` | Create persisted node. Body: `label` (required), `description`, `section` (trimmed, up to `MENU_SECTION_MAX_LENGTH`, 60 characters; empty means none), `seoTitle` (up to `SEARCH_TITLE_LIMITS.max`, 120 characters; empty clears it), `url`, `icon`, `order`, `parent` (24-hex ObjectId), `enabled`, `hidden`, `requiresGroups`, `requiresAdmin` |
| PATCH | `/api/menu/:id` | `requireAdmin` | Update node (any fields) |
| DELETE | `/api/menu/:id` | `requireAdmin` | Delete node — no cascade |
| PUT | `/api/menu/namespace/:namespace/config` | `requireAdmin` | Replace config. Body: `overflow`, `icons`, `layout`, `styling` |
| DELETE | `/api/menu/namespace/:namespace/config` | `requireAdmin` | Reset config to defaults |

## WebSocket Events

| Event | Payload | Semantics |
|-------|---------|-----------|
| `menu:update` | `{ event: 'after:create'\|'after:update'\|'after:delete', namespace, nodeId, timestamp }` | Refetch signal only — no tree body. Per-user gating means no single tree shape fits every client; receivers re-request `GET /api/menu?namespace=...` with their own cookie and get their filtered view. Admin-item mutations are therefore safe to broadcast globally |
| `menu:namespace-config:update` | `{ namespace, config, timestamp }` | Config changed or reset; carries the full config (not gated) |

## Storage

| Collection | Keyed by | Contents |
|------------|----------|----------|
| `menu_nodes` | `_id` | Persisted (`persist=true`) nodes only — admin-created entries. Memory-only nodes never appear here |
| `menu_node_overrides` | `(namespace, url)` | Admin customizations of memory-only nodes: `order`, `label`, `description`, `section`, `seoTitle`, `icon`, `enabled`, `hidden`. An empty `seoTitle` or `section` here is kept, so an admin can clear a title or section the code sets. Applied over plugin defaults on every re-registration, so customizations survive restarts without plugin code changes. URL is the stable identity — URL-less nodes are ineligible; a URL change on a memory-only node does not survive restart |
| `menu_namespace_config` | `namespace` | Per-namespace rendering config (`overflow`, `icons`, `layout`, `styling`) |

The Database tab of `/system/menu` browses all three through the core `CollectionBrowser` with the `menu_` prefix, which nothing else uses. Editing is off there: the service loads these collections into memory at startup and serves every read from memory, so an edited document would not reach the live menu until the next restart, and the next save from the Items or Configuration tab would overwrite it. Deleting stays on, because the browser is the only place to remove an override row that a removed plugin left behind; the deletion takes effect at the next restart.

## Node Semantics

**Dual persistence.** `persist=false` (default) creates a memory-only node — plugins and modules use this for runtime pages, re-registering on every boot. `persist=true` writes to `menu_nodes` — the admin API's mode for manual entries.

**Origin tag (admin reads only).** `IMenuNode` carries no manual-vs-plugin flag; storing one would drift. `getTreeAdminView()` computes `origin` at read time from `persistedNodeIds` and the cached override keys, served exclusively from `GET /api/menu/manage`. `GET /api/menu` never changes shape by privilege.

| Origin | Meaning |
|--------|---------|
| `manual` | Persisted in `menu_nodes`; CRUD survives restart |
| `plugin` | Memory-only, no override row; delete removes only the in-memory copy — reappears on next boot |
| `plugin-overridden` | Memory-only with a `menu_node_overrides` row; plugin owns lifecycle, overrides survive restarts |

**Auto-derived URLs.** Container nodes that omit `url` get one by slugifying the label: `/{slug}` at root, `{parent-url}/{slug}` nested. The derived URL is the override key and the category-landing-page route. Slugification producing an empty string throws.

**Category landing pages.** Every container with children gets an auto page at its URL: the frontend catch-all route (`app/[lang]/(site)/[...slug]/page.tsx`) calls `GET /api/menu/resolve?url=...` through `fetchMenuCategory` (`src/frontend/modules/menu/lib/`) and renders a card grid of children (icon, label, `description`), each drawn with the core `LinkCard`. A real page registered at the same URL takes precedence, and so does a landing page the pages module serves for a root of its page structure, such as `/articles`; see [Page Structure](../pages/README.md#page-structure). A CMS page's breadcrumb trail comes from that structure and not from the menu, but it names a root with the menu translation key for the root's address, so translating a container's label also translates the breadcrumb step that links to it.

**Translated labels.** `MenuNavClient` renders every label through the localization module's `t()` in the `core` namespace, so a menu on a translated page shows the translations saved on `/system/localization`, and falls back to the stored English label when none exists. The key is `menu.<namespace>.url:<url>`, with slashes turned into colons and any other character the localization API refuses turned into underscores (`menuTranslationKey` in `src/frontend/modules/menu/lib/`). When a character had to be replaced or the key was cut to the 200-character limit, an eight-character hash of the original URL is appended, so two URLs that flatten alike still get separate keys; ordinary slug URLs never need it and stay readable. It is built from the URL rather than `_id` because memory-only nodes get a fresh `_id` on every boot, which is the same reason overrides are keyed by URL. Renaming a label keeps the key, so the existing translation shows as stale; changing a URL starts a new key. A node with no URL falls back to `menu.<namespace>.label:<label>`, which is rare because containers get a derived URL. The accessible names built from labels ("Expand {label} submenu", "More {namespace} menu items") are translated too, under `menu.nav.*`. Keys are discovered as the server renders them, so a label that only appears inside an opened dropdown or the "More" list must be added by hand on the Translations tab — or appears on its own once a visitor loads its category's landing page, which renders the same keys.

**Icons render on the server.** A node's `icon` is a Lucide export name, and turning a name into a component needs the whole `lucide-react` namespace, over 500 KB. The root layout therefore collects every icon name in the menu trees it fetched (`collectMenuIconNames`) and in the sign-in tray's links (`collectWidgetIconNames`), renders each one on the server (`buildMenuIconSeed`, exported from `src/frontend/modules/menu/server.ts`), and passes them down through `MenuIconSeedProvider`. `MenuNodeIcon` draws from that seed and loads the library in its own chunk only for a name the seed lacks, such as an icon added by a `menu:update` refetch or one on an admin page's own tab row. Never import `iconResolver` from a `'use client'` module except behind `next/dynamic`, or the whole library ships with every page.

Category landing pages (`CategoryLandingPage`) translate through the same keys, so one translation covers an item's menu link and its card. They also translate descriptions, under the label key plus `.description`, and the catch-all route uses both keys for the page's metadata so search engines see the translated description and a translated title. Landing pages resolve in `main`, so their keys use that namespace. Section headings are translated under the container's label key plus `.section.<slug>.<hash>` (`menuSectionTranslationKey`), where the slug is a readable form of the heading and the hash is of its exact text, so headings that differ only in case or punctuation keep separate translations. The "On this page" label and the "Other" heading are interface text, under `menu.landing.onThisPage` and `menu.landing.otherSection`.

### Landing page sections

A landing page with many children, such as `/tools`, is hard to scan as one grid, so a child can set `section`, the heading its card is grouped under. `groupLandingSections` (`src/frontend/modules/menu/lib/`) gathers siblings whose trimmed `section` matches exactly, and `CategoryLandingPage` draws one `<h2>` and card grid per group.

| Rule | Behaviour |
|------|-----------|
| Section order | The order of each section's lowest-ordered child, so a section moves by changing its members' `order`. A component that owns several sections gives each one a band of `order` values; the tools module's bands are in its [README](../tools/README.md#menu-registration) |
| No section | Children with an empty or missing `section` go into a last group headed "Other". When no child sets one, the page stays a single grid with no headings |
| Jump links | With two or more sections, an "On this page" row of links to each heading sits under the page header. It wraps instead of scrolling sideways, so no link is hidden off-screen, and it is not sticky, so it never covers content |
| Heading ids | `section-<slug>` from the English heading, so a shared `#section-...` link opens the same section on a translated page. A heading with no ASCII letters gets a numbered id, and a repeated id gets `-2`, `-3` |
| Phone layout | The sections list is a size container. Below 480px wide, `LinkCard` sets its icon beside the heading and uses smaller padding, so each card is shorter |

An admin sets or clears a node's section in the **Landing page section** field of the `/system/menu` item form, which suggests the sections the node's siblings already use, so a typo does not split a group. For a memory-only node the value is saved as an override, like the search title, but the form sends `section` only when the admin changed it. Saving an edit to some other field therefore leaves the section to the code, so a section the code adds or renames later still applies.

**Search titles.** A label is often one word, such as "Tools", which tells a searcher nothing. A container can therefore carry `seoTitle`, the landing page's `<title>`, set in code (the tools module sets one on `/tools`) or in the **Search title** field of the `/system/menu` item form. `resolveLandingSearchTitle` (`src/frontend/modules/menu/lib/`) chooses the title:

| Case | `<title>` |
|------|-----------|
| No `seoTitle` | The translated label followed by `\| TronRelic` |
| `seoTitle`, English page | `seoTitle` as written |
| `seoTitle`, translated page, translation saved | The translation, stored under the label key plus `.seoTitle` |
| `seoTitle`, translated page, no translation yet | The translated label followed by `\| TronRelic`, rather than an English title on a translated page |

The `.seoTitle` key is looked up on every render, so it shows on `/system/localization` as missing until it is translated. Search results usually cut a title off after about 60 characters (`SEARCH_TITLE_LIMITS.budget`), and the form counts toward that. The page structure's landing pages, such as `/articles`, use the same rule with their root's `seoTitle`.

Menu links and landing-page cards also pass through `localizeHref` (see the [Localization README](../localization/README.md#translating-text-in-code)), so on a translated page a link whose target is published in the same language points at that language's address, and active-item highlighting compares against it.

**Disabled versus hidden.** Two flags take a node out of the menu, and they differ in what else stops working.

| Field | Navigation (`GET /api/menu`) | Own landing page (`/resolve`) | Card on parent's landing page |
|-------|------------------------------|-------------------------------|-------------------------------|
| `enabled: false` | Removed, with descendants | 404 | Removed |
| `hidden: true` | Removed, with descendants | Still resolves | Still shown |

Use `hidden` for a page that should exist without a menu entry, such as a category landing page linked from elsewhere. The filter lives in the controller's navigation read only (`publicTreeView`); the service's tree methods, the admin view, and `resolve` ignore the flag. The `/system/menu` Items table has an **In menu** switch for it.

## Visibility Gating

Two independent node fields, ANDed. The filter lives in `getTreeForUser`/`getChildrenForUser`; the controller builds `IMenuViewer` (`{ groups, isAdmin }`) from `req.authSession` per request. Anonymous visitors pass `undefined` and see only ungated nodes.

| Field | Shape | Semantics |
|-------|-------|-----------|
| `requiresGroups` | `string[]?` | Visible if the viewer is in *any* listed group id (OR-of-membership; ids reference `module_user_groups`) |
| `requiresAdmin` | `boolean?` | Visible only when the viewer's admin flag is true |

`requiresAdmin` (per-user, cookie-identity read filter) is **not** the `requireAdmin` middleware (shared-token/admin-session gate on mutating endpoints). They coexist: mutations stay token-gated while reads filter per-user, so admin items are invisible to ordinary visitors.

### The System Container

All admin menu items live in `main` as a subtree rooted at the fixed sentinel `MAIN_SYSTEM_CONTAINER_ID`, seeded by `MenuModule.run()`. Register admin items by importing the constant and parenting under it:

```typescript
import { MAIN_SYSTEM_CONTAINER_ID } from '../menu/index.js';

await menuService.create({
    namespace: 'main', label: 'Logs', url: '/system/logs',
    icon: 'ScrollText', order: 30, parent: MAIN_SYSTEM_CONTAINER_ID, enabled: true
});
```

The id is a 24-hex ObjectId string (not a colon-string like `'main:system'`) because the controller validates `parent`/`:id` with `OBJECT_ID_REGEX` and persistence wraps `parent` in `new ObjectId(...)` — a non-hex sentinel would force special-casing across every layer, an invariant that drifts silently.

Callers never set `requiresAdmin` themselves under System: `create`/`update` walk the parent chain and force `requiresAdmin: true` whenever the container appears above the node, making the gate non-bypassable even against an explicit `requiresAdmin: false`. Reparenting *into* the subtree applies the rule; reparenting *out* preserves the flag (clearing a gate is an explicit operator decision). There is no `system` namespace — `ADMIN_NAMESPACES` remains an empty typed extension point.

## Plugin Integration

Plugins register memory-only nodes in a `menuService.subscribe('ready', ...)` callback during `init()` (core modules register directly in `run()` — the service is already up). Track created node ids and delete them in `disable()`.

```typescript
menuService.subscribe('ready', async () => {
    await menuService.create({
        namespace: 'main', label: 'My Plugin', url: `/plugins/${manifest.id}`,
        icon: 'Puzzle', order: 100, parent: null, enabled: true
    }); // persist defaults to false (memory-only)
});
```

## Submenu Pattern (Namespaced Tab Rows)

An admin page's submenu — the in-page tab row on a surface like `/system/account-history` — is just a menu, and backing it with the menu service is **the only authorized pattern for core and module admin pages.** Hand-rolled `<button>` arrays, `.segmented-control` strips, and per-page `styles.tab` rows are **not permitted**: they duplicate code and forfeit per-user gating, ordering, live `menu:update` refresh, and runtime extensibility — a *different* plugin can contribute a tab by registering a node, which a hand-rolled array cannot.

**Reference implementation:** `/system/account-history`. `AccountHistoryModule.run()` registers the `account-history` namespace nodes; `AccountHistoryAdminClient.tsx` renders them with `MenuNavClient`. Copy that surface. This module's own page follows it too: `MenuModule.run()` registers the `menu` namespace, and `MenuAdminClient.tsx` renders it.

Register each tab as a memory-only leaf in a dedicated namespace (not `main`) — keeping it out of `main` keeps tabs out of the global nav chrome. The namespace sits outside the System container, so the non-bypassable `requiresAdmin` force does **not** apply: the caller owns security and sets `requiresAdmin` per node explicitly (see [The System Container](#the-system-container)).

The frontend renders the row with `MenuNavClient` (`src/frontend/components/layout/MenuNav/`). Two additive opt-in props; both default undefined, so existing navigation consumers are unchanged:

| Prop | Effect when set |
|------|-----------------|
| `onItemSelect(item, event)` | Leaf clicks call this and suppress navigation — the page drives `activeTab` (e.g. a `?tab=` query param) instead of routing |
| `activeUrl` | Highlights the leaf whose `url` matches, bypassing pathname matching — required because the route is identical across tabs |

Either prop makes the row a tab row, which behaves differently from the header menu in three ways:

- **It is a size container.** The tabs no longer count toward the row's width, so a row of tabs cannot widen the page around it. The row takes its width from its host, so stretch it across a column (a `Stack`, `Section`, or `Page` does this). A wrapper beside other controls needs `flex: 1 1 auto`, as on `/system/traffic`; a wrapper that sizes to its content leaves the row zero wide.
- **Narrow rows tighten.** Below 480px the tabs take compact padding and hide their icons, keeping their labels, before anything folds into "More".
- **The selected tab stays visible.** `MenuNavClient` passes the active item to `PriorityNav` as `activeId`, which keeps it in the row in place of the last tab that fits. If it still ends up in "More", the "More" button is drawn as active and shows its label. The header menu gets the same swap, but its "More" button stays icon-only.

Because `onItemSelect` is a function it cannot cross the server boundary — the consumer is the page's own client component (holding `activeTab` state and the SSR-fetched namespace tree), rendering `MenuNavClient` directly rather than `MenuNavSSR`. **Core admin pages** render `MenuNavClient` directly. **Plugins** cannot import core components, so they consume `context.layout.SubMenu` (a thin wrapper with a friendlier `onSelect(item)` callback), register tabs via `context.menuService.create(...)`, and fetch the namespace tree SSR-first through `serverDataFetcher`. See [plugins-frontend-context-ui.md](../../../../docs/plugins/plugins-frontend-context-ui.md#submenu--in-page-tab-navigation).

```typescript
// Backend: core module in run(); plugin inside subscribe('ready', ...).
await menuService.create({
    namespace: 'account-history', label: 'Tracked Accounts',
    url: '/system/account-history?tab=accounts', icon: 'List',
    order: 0, parent: null, enabled: true,
    requiresAdmin: true // caller owns gating outside the System subtree
});
```

```tsx
// Frontend (core page client component)
<MenuNavClient
    namespace="account-history"
    items={submenuTree}
    generatedAt={generatedAt}
    activeUrl={`/system/account-history?tab=${activeTab}`}
    onItemSelect={(item) => setActiveTab(tabFromUrl(item.url))}
/>
```

## Lifecycle

**`init()`** (deps: `database`, `serviceRegistry`, `app`) wires the `MenuService` singleton (`setDependencies(database, logger)` → `getInstance`, passing the module's child logger), awaits `initialize()` (loads `menu_nodes`, builds the tree, emits `init`/`ready`/`loaded`), and constructs the controller. **`run()`** publishes `'menu'` on the service registry, seeds the System container (memory-only, order 9999) and the `/system/menu` admin item, registers that page's four tab nodes in the `menu` namespace (memory-only, `requiresAdmin: true` on each), then mounts `/api/menu`. Runs before every other feature module so their `run()` registrations find the service ready.

## Related

- [Module Architecture](../../../../docs/system/modules/modules-architecture.md) — IModule contract, bootstrap order, service registry
- [plugins-page-registration-menu.md](../../../../docs/plugins/plugins-page-registration-menu.md) — plugin-side menu registration patterns
- [system-api-websockets.md](../../../../docs/system/system-api-websockets.md) — real-time event catalog
