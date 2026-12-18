# Widgets Module

Owns every concern of the widget subsystem behind a single public surface: `IWidgetsService`, registered on the service registry as `'widgets'` during `WidgetsModule.run()`. Plugins, core modules, admin controllers, and the SSR router all reach widget functionality through this one service — there is no other entry point.

## Quick Reference

| | |
|---|---|
| Module id | `widgets` |
| Admin UI | `/system/widgets` — Placements tab (the editor, `src/frontend/modules/widgets/`), Database tab (`CollectionBrowser` scoped to `module_widgets_`), and Logs tab (`SystemLogsMonitor` scoped to `tronrelic:widgets`, where failed widget data fetches and failed placement writes are logged) |
| Public service | `'widgets'` on the service registry (`IWidgetsService`) |
| Backend API base | `/api/admin/system/widgets/placements`, `/api/admin/system/widget-types`, `/api/admin/system/zones` (now also `PATCH /:zoneId/layout`), plus SSR fetch at `/api/widgets` |
| WebSocket event | `widgets:placements-update` (also fired on zone-layout change — no separate event) |
| Types package | `@delphian/tronrelic-types` — `IWidgetsService`, `IAuthButtonLink`, `WIDGET_ICON_FORMAT`, `WIDGET_IMAGE_FORMAT`, `WIDGET_MENU_NAMESPACE_FORMAT`, `IRegisterWidgetTypeInput`, `IRegisterZoneInput`, `IRegisterWidgetInput`, `IWidgetPlacement`, `IPlacementInput`, `IPlacementPatch`, `WidgetTitleSize`, `WidgetShowOn`, `IPlacementListFilter`, `IWidgetType`, `IWidgetPlacementContext`, `IWidgetVisitor`, `IZoneDescriptor`, `IZoneSnapshot`, `IZoneLayoutConfig`, `IWidgetTypeSnapshot`, `zoneAcceptsRouteFilter`, `SITE_ZONE_ROUTE_FILTER_REASON`, and for embedded widgets `IWidgetEmbed`, `IWidgetEmbedContext`, `IWidgetEmbedSegment`, `WIDGET_EMBED_MARKUP`, `parseWidgetEmbed`, `encodeWidgetEmbed`, `splitWidgetEmbeds` |
| Storage | `module_widgets_placements`, `module_widgets_zone_layouts` (MongoDB) |
| Migration | `module:widgets:001_create_widget_placements` (placements collection + 4 indexes); `module:widgets:002_seed_block_ticker_placement` (idempotent seed of one operator-source `core:block-ticker` placement in `ticker-after`, guarded on absence so it runs once and never fights an operator edit); `module:widgets:003_add_parent_id_index` (sparse `parentId` index for child grouping); `module:widgets:004_repair_plugin_placement_index` (drops the mis-scoped sparse unique `(typeId, pluginId)` index and recreates it partial — `partialFilterExpression: { pluginId: { $exists: true } }` — so operators can place a widget type more than once). The zone-layouts collection needs no migration — `ZoneLayoutService.load()` creates its unique index idempotently at boot. |
| System menu node | "Widgets" under the System container — seeded by `WidgetsModule.run()` |
| Submenu namespace | `widgets` — memory-only tab nodes (`?tab=placements`, `?tab=database`, `?tab=logs`) seeded by `WidgetsModule.run()`; the page renders them with `MenuNavClient` (menu module's Submenu Pattern) |

## Source Map

| File | Purpose |
|------|---------|
| `WidgetsModule.ts` | `IModule` impl: wires registries, placement service, resolver, widgets service, mounts three admin routers, seeds menu entry |
| `widgets.service.ts` | `WidgetsService` singleton implementing `IWidgetsService`. Composes the three internal collaborators behind one surface; published on the service registry |
| `placements/placement.service.ts` | `IPlacementService` singleton (internal): CRUD, `ensurePluginPlacement`, `findByRoute`, `restoreToPluginDefaults`, `detachChildrenOf` (container-delete child relocation), broadcast hook |
| `placements/placement-resolver.ts` | SSR-time join of placements ↔ widget-type descriptors with 5s timeout and JSON serialisability check |
| `placements/WidgetRouteCache.ts` | Per-route cache of the resolver's shared step: 5s expiry, concurrent requests for a route share one resolution, 200-route cap, cleared by `WidgetsService` on every write. Per-visitor fetchers run after it |
| `placements/run-widget-fetcher.ts` | `runWidgetFetcher` — runs one data fetcher under the 5-second limit with the JSON round-trip check, logging and skipping on failure. Shared by the placement resolver and the embed resolver |
| `embeds/embed-resolver.ts` | `EmbedResolver` — fetches data for widgets embedded in page and post bodies, behind `resolveEmbeds`. See [Embedded widgets](#embedded-widgets) |
| `widget-types/instance-config-validator.ts` | `InstanceConfigValidator` — the AJV check of settings against a type's `configSchema`, with the custom formats registered. Shared by the placements controller and the embed resolver |
| `placements/route-matcher.ts` | `routeMatches` predicate, `normaliseRoutePattern` validator, `partitionRoutePatterns` for the admin path |
| `widget-types/widget-type-registry.ts` | Internal widget-type registry — instantiated by `WidgetsModule.init()` |
| `widget-types/define-widget-type.ts` | Descriptor mint — runtime registry refuses unminted descriptors |
| `zones/zone-registry.ts` | Internal zone registry — instantiated by `WidgetsModule.init()`; each snapshot record carries a descriptor-derived `layoutConfig` default |
| `zones/zone-layout.service.ts` | Internal singleton storing operator flexbox overrides (`module_widgets_zone_layouts`); in-memory cache + `defaultLayoutConfigFor(hint)` |
| `zones/define-zone.ts` | Zone descriptor mint |
| `css/ScopedCssValidator.ts` | PostCSS check for operator `customCss` on zones and placements before it is stored. Zones construct it declarations-only; placements construct it with nested rules allowed. See [Custom CSS](#custom-css) |
| `zones/descriptors.ts` | Core zone descriptors as plain `IRegisterZoneInput[]` (`site-top`, the `Site Header` zone — id `ticker-after` — `footer`, `mobile-tab-bar`, and the core and plugin page zones); `WidgetsModule.run()` iterates and registers them via the public service |
| `widget-types/core-widget-types.ts` | Core widget-type catalog, built by `buildCoreWidgetTypeDescriptors(deps)` (`core:raw-html`, `core:world-clocks`, `core:layout-group`, `core:block-ticker`, `core:network-activity`, `core:auth-button`, `core:site-logo`, `core:main-menu` (the menu widget), `core:language-switcher`, `core:tab-bar`); `WidgetsModule.run()` registers each as `'core'`-owned. Frontend renderers live in `components/widgets/widgets.core.ts` |
| `database/IZoneLayoutDocument.ts` | `module_widgets_zone_layouts` document shape + collection constant |
| `api/zones.controller.ts` / `zones.routes.ts` | Read-only zone snapshot adapter over `IWidgetsService.listZones()` |
| `api/widget-types.controller.ts` / `widget-types.routes.ts` | Read-only widget-type snapshot adapter over `IWidgetsService.listTypes()` |
| `api/placements.controller.ts` / `placements.routes.ts` | Placement CRUD + restore-defaults adapter over `IWidgetsService` |
| `database/IWidgetPlacementDocument.ts` | Mongo document shape + collection constant |
| `migrations/001_create_placements_collection.ts` | Initial schema |

## Public Service Contract

`IWidgetsService` (defined in `@delphian/tronrelic-types`) exposes three groups of operations:

**Discovery** — `listZones()`, `listTypes()`, `hasZone(id)`, `hasType(id)`, `fetchWidgetsForRoute(route, params?, language?, visitor?)`, `resolveEmbeds(html, context)`. `fetchWidgetsForRoute` is the SSR entry point that `GET /api/widgets` adapts; `resolveEmbeds` is what the page and blog endpoints call for widgets embedded in a body.

**Registration** — `registerType(input, ownerId)`, `registerZone(input, ownerId)`, `registerWidget(input, ownerId)` (combined type + default placement), `unregisterAllForOwner(ownerId)`. Identity is trust-based: the caller passes `ownerId`, the service trusts it. Matches the rest of the service registry.

**Placement CRUD** — `listPlacements(filter?)`, `findPlacementById(id)`, `createPlacement(input)`, `updatePlacement(id, patch)`, `deletePlacement(id)`, `restorePluginDefaults(id)`. The admin controllers are thin HTTP adapters over these.

Internal types (`IZoneRegistry`, `IWidgetTypeRegistry`, `IPlacementService`, `IPluginPlacementInput`, `IDefineZoneOptions`, `IDefineWidgetTypeOptions`) remain exported from `@delphian/tronrelic-types` because the module's own implementation references them, but consumers must not import them — they are not part of the public surface and the convention is enforced by review, not by the type system.

## REST Contract

All endpoints require admin auth (cookie path: verified wallet + admin group; service-token path: `ADMIN_API_TOKEN` via `x-admin-token` or `Authorization: Bearer`). All three routers chain `createAdminRateLimiter` before `requireAdmin`.

### Zones

| Method | Path | Body | Returns | Notes |
|---|---|---|---|---|
| GET | `/api/admin/system/zones` | — | `IZoneSnapshot` — tracks (one per host) → zones, each carrying its effective `layoutConfig` | |
| PATCH | `/api/admin/system/zones/:zoneId/layout` | `IZoneLayoutConfig` | `{ success, layoutConfig }` | 404 unknown zone; 400 off-enum flex value. Persists the operator's flexbox override, including the optional `collapseBelow` breakpoint |

### Widget Types — read-only

| Method | Path | Returns |
|---|---|---|
| GET | `/api/admin/system/widget-types` | `IWidgetTypeSnapshot` — groups (one per declaring plugin) → types |

### Placements — full CRUD

| Method | Path | Body | Returns | Notes |
|---|---|---|---|---|
| GET | `/api/admin/system/widgets/placements` | — | `{ success, placements: IWidgetPlacement[] }` | Query: `zoneId?`, `pluginId?`, `source?` (`plugin`\|`operator`), `enabledOnly?` |
| GET | `/api/admin/system/widgets/placements/:id` | — | `{ success, placement }` or 404 | |
| POST | `/api/admin/system/widgets/placements` | `IPlacementInput` | `{ success, placement }` 201 | Always `source: 'operator'`; rejects unknown `typeId`/`zoneId`, and a non-empty `routes` on a top-level row in a site-wide zone (400, see [Site-wide zones take no route filter](#site-wide-zones-take-no-route-filter)). Optional `parentId` nests the row in a layout group (400 if the parent isn't a top-level `core:layout-group`); a nested row's `zoneId` is forced to the parent's zone and its `routes` cleared |
| PATCH | `/api/admin/system/widgets/placements/:id` | `IPlacementPatch` | `{ success, placement }` or 404 | Operator-editable on every row, including plugin-source. `title: null` / `titleUrl: null` clears that field; `titleUrl` must be a root-relative internal path. `titleSize` is three-state like `title` — one of the `heading-*` tokens sets the chrome-title size, `null` reverts it to the default `heading-md`, omission leaves it unchanged. `parentId` is three-state like `title` — a 24-hex id attaches (forcing zone, and clearing routes when the patch does not state a filter of its own), `null` detaches to the zone and copies the former container's `routes` onto the row when the row has no filter of its own, unless the same patch states its own `routes`; omission leaves nesting unchanged. A non-empty `routes` on a row that is still nested once the patch applies is rejected 400, whether the patch omits `parentId`, echoes the current one, or states a new one — detach it in the same patch to scope it. A patch that leaves a top-level row in a site-wide zone with a non-empty `routes` is rejected 400 too (see [Site-wide zones take no route filter](#site-wide-zones-take-no-route-filter)). `layoutWeight` is three-state too — an integer 1–12 sets the row's relative width, `null` clears it to auto, omission leaves it unchanged. `showOn` is three-state as well — `mobile` or `desktop` limits the row to that class of screen, `null` shows it on every screen, omission leaves it unchanged; any other value returns 400. `customCss` is three-state as well — a string sets it (blank clears it), `null` clears it, omission leaves it unchanged; a value the [scoped-CSS check](#custom-css) refuses returns 400 with `errors` |
| DELETE | `/api/admin/system/widgets/placements/:id` | — | 204 / 400 / 404 | 400 on plugin-source rows (use disable or restore-defaults). Deleting a `core:layout-group` container detaches its children back to the zone (clears their `parentId`, and copies the container's `routes` onto each child) rather than cascade-deleting them |
| POST | `/api/admin/system/widgets/placements/:id/restore-defaults` | — | `{ success, placement }` | 400 on operator rows; 409 when plugin has not registered in this process |

### SSR Fetch

| Method | Path | Returns |
|---|---|---|
| GET | `/api/widgets?route=<path>&params=<json>&language=<code>` | `{ widgets: IWidgetData[], zones: Record<string, IZoneLayoutConfig> }` — pre-fetched data plus each zone's effective flexbox layout, ready for SSR embedding. `language` is the page's language; absent or malformed means English. The frontend's `fetchWidgetsForRoute` sends it from the routed-language header the middleware sets |

The pre-split admin read endpoints (`/api/widgets/all`, `/api/widgets/zones/:zone`) have been deleted. Admin reads happen on the admin namespace above.

## Route Pattern Grammar

`routes` arrays accept three forms, validated by `normaliseRoutePattern` and matched by `routeMatches`:

| Form | Matches | Example |
|---|---|---|
| Exact | The literal path, nothing else | `/`, `/markets` |
| Single-segment glob | One trailing segment, no deeper | `/tools/*` matches `/tools/energy-estimator`, not `/tools/energy-estimator/faq` |
| Deep glob | Any depth below the prefix | `/system/**` matches `/system/plugins/trp-forum` |

Empty `routes: []` matches every route. Glob markers are only valid at the trailing position — `/*/markets` is rejected at write time.

### Site-wide zones take no route filter

A top-level placement in a zone with `host: 'site'` (`site-top`, `ticker-after`, `footer`, `mobile-tab-bar`) must have `routes: []`. Those zones are drawn by the root layout, and Next.js does not render the root layout again when a visitor moves between pages without a full reload, so a widget limited to some pages there would keep showing, or keep missing, from the page the visitor arrived on until they reloaded. `zoneAcceptsRouteFilter(host)` in the types package holds the rule. `WidgetsService` applies it on create, on any patch that leaves a top-level row in such a zone with a filter (adding one, or moving a filtered row in), when a detached row would inherit its container's filter, and on a plugin's default placement in `registerWidget`, throwing `RouteFilterOnSiteZoneError` (HTTP 400). The error's message is `SITE_ZONE_ROUTE_FILTER_REASON`, the same text the admin editor shows when an operator picks "Only some pages" in one of these zones; the editor keeps the choice on Every page, and a widget dropped into such a zone starts on Every page. Rows stored before the rule are left alone until they are edited.

The core page zones (`main-before`, `main-after`) do accept filters, although the `(core)` layout draws them and is not rendered again either: they follow the visitor by refetching `/api/widgets` in the browser when the path changes (`useRouteWidgets` in `src/frontend/components/widgets/`).

## WebSocket Contract

| Event | Direction | Payload | Audience |
|---|---|---|---|
| `widgets:placements-update` | server → all | `{ event: 'placement:created' \| 'placement:updated' \| 'placement:deleted' \| 'placement:restored', placementId, zoneId?, timestamp }` | All connected sockets — public pages must refetch widget data to pick up operator changes |

The placement service emits via a callback `WidgetsModule.init()` wires to `WebSocketService.getInstance().emit(...)`. The zone-layout store reuses this same event (`placementId: ''`, `zoneId` set) on a layout write rather than introducing a new event — the admin editor refetches zones and placements together. Broadcast failures are logged but do not roll back the mutation.

## Storage Schema

`module_widgets_placements` collection (one row per placement):

| Field | Type | Notes |
|---|---|---|
| `_id` | ObjectId | |
| `typeId` | string | Widget-type id this placement renders |
| `zoneId` | string | Zone id this placement targets |
| `parentId` | ObjectId? | Set only on a child nested in a `core:layout-group`; references the container row's `_id`. Exposed publicly as the hex string `parentId`. Sparse-indexed (migration 003) |
| `routes` | string[] | Route filter — empty matches every route |
| `order` | number | Sort key within zone (lower renders first); plugin default `100` |
| `layoutWeight` | number? | Relative row width as a flex weight (`flex-grow` against a zero basis) when the container lays out in a row; absent means auto width. Bounded 1–12 at the admin boundary. Cleared on restore-defaults alongside `parentId` |
| `showOn` | `'mobile'` \| `'desktop'`? | Limits the row to pages 768px wide or narrower, or to wider ones. Absent means every screen. Survives restore-defaults. See [Screen-class limits](#screen-class-limits) |
| `title` | string? | Operator override of widget heading. Rendered by `WidgetTitle` through `t()` as `core` key `widgets.placement.<placementId>.title`, so it is translatable on `/system/localization` with no setup. Recreating a placement gives it a new id, and its translation does not follow |
| `titleUrl` | string? | Operator-only root-relative URL that links the heading; only renders when `title` is set. Passed through `useLocalizedHref`, so on a translated page it keeps the language prefix when the target is published in that language |
| `titleSize` | string? | Operator-only heading-size token (`heading-xs`\|`sm`\|`md`\|`lg`\|`xl`) for the chrome title; absent renders `heading-md` |
| `customCss` | string? | Operator-only CSS scoped to this placement's element, up to 4,000 characters. Survives restore-defaults. See [Custom CSS](#custom-css) |
| `instanceConfig` | object? | Per-instance config; the type's data fetcher consumes it |
| `enabled` | boolean | `false` hides the row at SSR resolve |
| `source` | `'plugin'` \| `'operator'` | Discriminator; controls disable vs. delete semantics |
| `pluginId` | string? | Set only when `source === 'plugin'` |
| `createdAt` / `updatedAt` | Date | |

Indexes: `(typeId, pluginId)` unique for plugin-row atomicity — **partial**, `partialFilterExpression: { pluginId: { $exists: true } }` (migration 004; migration 001 created it `sparse`, which wrongly indexed pluginId-less operator rows and blocked a second operator placement of the same `typeId`); `(enabled, zoneId, order)` for SSR queries; `routes` multikey; `source` (all migration 001). Because the unique index covers only plugin rows, operator-source placements may repeat a `typeId` in any zone freely.

`module_widgets_zone_layouts` collection (one row per zone with an operator override; zones with no row fall back to a descriptor-derived default):

| Field | Type | Notes |
|---|---|---|
| `_id` | ObjectId | |
| `zoneId` | string | Zone the override applies to. Unique index (created at boot by `ZoneLayoutService.load()`). |
| `preset` | string? | Last-selected named preset, or `custom` when hand-tuned |
| `flexDirection` / `justifyContent` / `alignItems` / `flexWrap` | string | Flex container properties |
| `gap` | string | Token gap size (`none`/`sm`/`md`/`lg` → `--gap-*`) |
| `collapseBelow` | string? | Container width below which the zone collapses to a stacked column (`never`/`mobile-sm`/`mobile-md`/`mobile-lg`/`tablet`/`desktop`). Absent/`never` keeps the row at every width |
| `updatedAt` | Date | |

## Lifecycle Semantics

**Plugin enable** — Plugin code calls `widgets.registerWidget(input, pluginId)` during `init()`. The service caches the original args under `${pluginId}::${typeId}` (for restore-defaults), mints a type descriptor via `defineWidgetType` and stores it in the type registry, then calls `placementService.ensurePluginPlacement(...)`, which creates the row with `enabled: true` only when it does not exist yet. Every field is written with `$setOnInsert`, so an existing row is never changed: this runs on every backend start, and an operator's edits, including switching the placement off, must survive the next deploy.

**`enabled` belongs to the operator.** No plugin lifecycle step writes it on an existing row. Before this rule, every start wrote `enabled: true` and plugin disable wrote `enabled: false`, so a plugin widget an operator switched off came back at the next deploy, and the two writes could not be told apart. A new widget should use `registerType` rather than `registerWidget`, so the operator decides where it appears at all.

**Plugin disable** — `PluginManagerService` looks up the widgets service from the registry and calls `widgets.unregisterAllForOwner(pluginId)`, which disposes every owned widget type and every owned zone. Placement rows are not modified. They stop rendering because the resolver skips a placement whose type is not registered, and they render again, switched on or off as the operator left them, when the plugin is next enabled. The plugin-default cache is *not* cleared so restore-defaults continues to work while the plugin is disabled. A row that an older version switched off when its plugin was disabled stays off after that plugin is enabled again; the operator switches it back on from `/system/widgets`.

**Operator create/edit/delete** — flows through the admin REST endpoints, which adapt to `IWidgetsService` methods. Operator-source rows go in with `source: 'operator'` and no `pluginId`. Plugin-source rows can be patched (order, routes, title, titleUrl, instanceConfig, enabled) but not deleted via the API; switching one off is the supported way to remove it from display, and it stays off.

**Restore-defaults** — only valid on plugin-source rows. The service looks up cached registration args by `(pluginId, typeId)` and applies them atomically via `placementService.restoreToPluginDefaults(id, defaults)`; the row's id and `createdAt` survive. Cache misses (plugin never registered this process) throw with a message that translates to HTTP 409 — re-enable the plugin to repopulate.

## Core Catalog

The platform ships its own zones and widget types, registered by `WidgetsModule.run()` as `'core'`-owned through the same public service plugins use — `registerZone` for zones, `registerType` for types. Core types use `registerType` (not `registerWidget`, which is plugin-only and creates a plugin-source placement); operators then place them from `/system/widgets` as `operator`-source rows. The one exception is `core:block-ticker`: because it was historically rendered unconditionally in the root layout, migration `002_seed_block_ticker_placement` seeds one operator-source placement in `ticker-after` so the site-wide ticker renders by default — operators remain free to move, reconfigure, or delete it.

**Zones** live in `zones/descriptors.ts`. The `Site top` zone (id `site-top`, `host: 'site'`) is the first element inside `<body>`, wrapped in the page's `<header>` landmark, and is where the site header is built: there is no fixed header component, only the core Site logo, Menu (set to the `main` namespace), and Sign-in button widgets an operator places here. The `Site Header` zone (id `ticker-after`, `host: 'site'`) renders directly below `site-top` and is where the block ticker is seeded; the `footer` zone (`host: 'site'`) renders below `<main>` inside a semantic `<footer>`. The `Mobile tab bar` zone (id `mobile-tab-bar`, `host: 'site'`) is drawn by `MobileTabBarZone` in `components/widgets` as the last element of the page, `position: sticky` against the bottom of the screen on pages 768px wide or narrower. Because it stays in the page flow it reserves its own rendered height, so the end of the page scrolls clear of it even when an operator adds a heading or a second widget. While the zone is empty it renders nothing at all, which is what keeps the tab bar opt-in. All four reach every route the root layout serves, admin pages included, and show the same widgets on every one of them: they take no route filter (see [Site-wide zones take no route filter](#site-wide-zones-take-no-route-filter)). Adding a zone requires a matching `<WidgetZone>` call site in a layout; descriptor and render site move together.

`site-top` deliberately applies no width constraint or styling of its own, so it can hold either a full-bleed strip or content aligned to the page. To reproduce the old header, place the logo, menu, and sign-in button in a `core:layout-group` laid out as a row, give the menu a width weight so it takes the spare space, and set the zone's `customCss` to a `max-width` and horizontal padding matching `<main>`. An operator shapes it through the zone's `layoutConfig` — arrangement, gap, `collapseBelow`, and `customCss` — the same controls every other zone exposes.

Each descriptor carries an optional `order` (`IZoneDescriptor.order`) that sets where the zone appears within its host track in the `/system/widgets` editor — lower sorts first, so the site track reads `site-top` (order `0`), `ticker-after` (order `10`), `footer` (order `90`), `mobile-tab-bar` (order `95`) rather than sorting alphabetically. `snapshot()` sorts by `order` then id; zones omitting it sort after explicitly-ordered ones. This orders the *zones* in the editor, distinct from the placement `order` that sorts widgets within a zone.

**Widget types** are built by `buildCoreWidgetTypeDescriptors(deps)` in `widget-types/core-widget-types.ts` — a factory, not a static array, because some fetchers need runtime dependencies. Ten ship today: `core:raw-html` (operator-authored HTML/text block, read from `instanceConfig`), `core:world-clocks` (configured time-zone row), `core:layout-group` (the structural container — see [Single-level grouping](#single-level-grouping)), `core:block-ticker` (the real-time blockchain status row), `core:network-activity` (the activity chart), `core:auth-button` (the site's sign-in / profile button), `core:site-logo` (the wordmark linking home, with editable text and an optional image before it), `core:main-menu` (labelled "Menu": navigation from the menu namespace its placement names, `main` by default, with an alignment setting), `core:language-switcher` (links to the current page in its other published languages), and `core:tab-bar` (phone navigation for the `mobile-tab-bar` zone; see [The tab bar](#the-tab-bar)). The ticker fetcher resolves the `'blockchain'` service from the registry at fetch time and returns `{ block }` — the latest processed block, or `null` when none is indexed (wrapped, never bare-null, so the resolver keeps the placement and the component still mounts to receive live `block:new` updates). raw-html, world-clocks, and layout-group ignore `deps`.

**A raw-html block can be translated.** Its optional `translationKey` setting (letters, digits, and `. _ : -`, up to 100 characters) makes `RawHtmlWidget` render the content through the localization module's `t()` as `widgets.rawHtml.<key>` in the `core` namespace, with the English content as the fallback. The block then appears on the Translations tab of `/system/localization` once a page showing it has rendered, and is flagged stale when the English changes. The payload is `{ content, mode, translationKey }`, where `translationKey` is `null` when unset; the fetcher drops a stored key the localization module would refuse, so a hand-edited row renders untranslated rather than never reaching that tab. With a key set, the schema limits `content` to 4,000 characters, because the localization module drops longer English text; the figure repeats `MAX_SOURCE_LENGTH` in the localization module, so change the two together. In `html` mode a translation is injected as raw markup, so the translators are trusted with HTML, the same as the operators who write the content. Leave the key empty for a block that should be the same in every language, such as an embed.

**The sign-in button is a widget, not part of the header.** Its fetcher reads the administrator's sign-in image from `ISystemConfigService` (injected into the module as `systemConfig`), falling back to `imageUrl: null` if the read fails so the site never loses its sign-in button. Whether the visitor is signed in is not in the payload: `AuthButtonWidget` reads it from the SSR-seeded session context, which keeps the payload the same for every visitor and so safe under the [route cache](#route-cache). A consequence is that a newly saved image can take up to five seconds to appear. Until an operator places the widget, typically in `site-top`, the site shows no sign-in button.

**Each placement can add a slide-out tray of links.** The placement settings are `links` (up to 12, each an `IAuthButtonLink` from the types package: `icon`, `label`, `url`, and `audience` of `everyone`, `signed-in`, or `signed-out`), `direction` (`right` or `down`), and `opacity` (40–100, the tray background's opacity in percent, default 85). The payload is `{ imageUrl, links, direction, opacity }`. The fetcher checks every link again and drops any whose URL is not a root-relative path or an absolute http(s) URL, whose icon cannot be a lucide name, or whose label is blank, so a hand-edited row costs one link rather than the button. The audience filter runs in the browser against the visitor's session, for the same route-cache reason as above. The frontend `AccountTray` (user module) decides when the button's click opens the tray. A signed-in visitor always gets the tray, which starts with a built-in Profile entry linking to `/profile`, lists the visible configured links, and ends with a built-in Sign out entry. Sign out is built in because Better Auth ends a session with a POST request, which a configured URL link cannot send. A signed-out visitor gets the tray only when they can see at least one configured link, and it then starts with a built-in Sign in entry; with no visible links their click is unchanged. `right` falls back to `down` when the viewport has no room beside the button. The tray renders in a `<body>` portal because every zone is a size container, which also makes it a stacking context that later page content would paint over.

**The site logo can show an image before its wordmark.** The placement settings are `text` (1–60 characters, default `TronRelic`) and `imageUrl`, which declares `WIDGET_IMAGE_FORMAT` so the placement form offers the file picker and the API refuses anything but a root-relative path or an absolute http(s) URL. The payload is `{ text, imageUrl }`, where `imageUrl` is `null` when unset. The fetcher checks the stored URL against the same format again and drops it when it fails, because the value becomes an `<img src>` on every page and a row edited by hand never went through the API. The wordmark always renders, even with an image, because it is the link's accessible name; the image carries empty alt text so a screen reader does not read the site name twice. The image is drawn at `--site-logo-image-height`, which matches the sign-in button's image.

**A menu's items never travel in widget data.** A menu tree is filtered per visitor — in `main`, admins see the System container — and the [route cache](#route-cache) shares one payload across visitors, so a tree in the payload would show one visitor's menu to the next. The menu widget's fetcher returns only `{ namespace, align }`. The placement setting `namespace` declares `WIDGET_MENU_NAMESPACE_FORMAT`, so the placement form offers a dropdown of the namespaces `GET /api/menu/namespaces` lists and the API refuses a value that cannot be a namespace name; it is optional and defaults to `main`, and the fetcher replaces a missing or malformed stored value with `main` because the root layout puts it in a menu API URL. The root layout fetches `main` alongside the widgets, then reads every other namespace out of the resolved widgets (`collectMenuNamespaces` in `components/widgets`), fetches each visitor's tree with their cookies (`fetchMenuNamespace` in the frontend menu module), and passes them all through `MenuSeedProvider`. `MenuWidget` reads its tree with `useMenuSeed(namespace)`, and `MenuNavClient` seeds Redux from it. Next.js does not render the root layout again on a client-side navigation, so a menu placed only on the page navigated to has no seed; `MenuWidget` then fetches its tree in the browser once. Item labels are translated by `MenuNavClient`; see [Translated labels](../menu/README.md#node-semantics) in the menu README. Menus need the visitor's session, which a [per-visitor type](#per-visitor-types) does not receive, so content that depends on who is signed in still follows this pattern: fetch it per request with the visitor's cookies outside the widget payload, and provide it to the widget.

**The menu widget's id still reads `core:main-menu`.** The widget once rendered only `main`. The id is stored on every placement row and widget migrations are run by an operator rather than at deploy, so renaming it would make every existing menu placement stop rendering until someone ran a migration.

**The language switcher's languages never travel in widget data either.** Which languages to offer depends on the page, and on a client-side navigation no widget data is fetched again, so a list in the payload would go stale. `core:language-switcher`'s fetcher returns only `{ display, mobileDisplay }`: `display` is `native` names or short `code`s, and `mobileDisplay` is `flags` (the default, flags only on pages 768px wide or narrower) or `labels`. `LanguageSwitcherWidget` reads the localization snapshot the root layout seeds through `LocalizationProvider`, matches the current path against the published routes, and renders nothing when the page exists only in English. See the [Localization README](../localization/README.md).

### The tab bar

`core:tab-bar` is phone navigation in the style the large crypto data sites use: the first items of a menu namespace as tabs, each an icon above a short label, plus an optional final Menu tab that opens a full-screen panel listing a whole namespace with the language switcher at the end. An operator turns it on by placing it in the `mobile-tab-bar` zone, and should then set the header menu placement's **Screens** to Desktop only, so a phone does not show the same links twice.

| Setting | Default | Meaning |
|---|---|---|
| `namespace` | `main` | The namespace whose first items become the tabs, in menu order. Items without a URL are skipped. Create a dedicated namespace at `/system/menu` to choose the tabs by hand, and give each item an icon |
| `maxTabs` | `4` | Link tabs shown, 2–5, not counting the Menu tab |
| `menuTab` | `true` | Whether the Menu tab and its panel are present |
| `panelNamespace` | `main` | The namespace the panel lists, up to three levels deep |
| `languageSwitcher` | `true` | Whether the panel ends with the language switcher |

Like the menu widget, the payload carries only these settings. The fetcher checks every value again and falls back to the default for anything it cannot use. `collectMenuNamespaces` reads both namespaces out of the payload (the panel namespace only while `menuTab` is on), so the root layout seeds both trees per visitor. The frontend lives in the menu module as `TabBar` and `MenuPanel` (`src/frontend/modules/menu/components/TabBar/`), reading trees through `useMenuTree`, the same hook `MenuWidget` uses; the panel renders inside the shared `SlideOver`.

### Screen-class limits

A placement's `showOn` hides it on one class of screen: `mobile` shows the row only on pages 768px wide or narrower, `desktop` only on wider pages. `WidgetZone` applies it as a class on the item, so the server sends the same HTML to every device and nothing re-renders on a resize. When every top-level placement in a zone has the same `showOn`, `WidgetZone` puts the same class on the zone's own wrapper, so a zone with nothing to show takes no place in the layout around it. Without that, a parent that spaces its children with a flex `gap`, as `PluginPageWithZones` does, would leave a blank band beside the empty wrapper.

The threshold is measured with `@container body`, against the `body` size container `globals.scss` declares, rather than against the zone the widget sits in. The `mobile-tab-bar` zone shows itself with the same query at the same width, so the header menu hides at exactly the width the tab bar appears. Measuring the zone instead would hide the menu at a slightly different width from where the bar appears, and leave a band of window widths showing neither.

A core widget type needs a matching frontend entry keyed by its `typeId` in `components/widgets/widgets.core.ts`. Each entry is a `next/dynamic` component around a dynamic `import()` of the component, so a page loads only the widgets it shows. `WidgetWithContext` consults that hand-written registry ahead of the generator-owned `widgets.generated.ts`, which holds one `next/dynamic` component per plugin keyed by plugin id, so core components resolve without the plugin-registry generator touching them. Use `next/dynamic` rather than `React.lazy` for a new entry: only `next/dynamic` makes the server link the chunk's stylesheet, so the widget is in the server HTML already styled and hydrates once its chunk arrives. Keep the literal `import()` inside the `dynamic()` call, because that is where Next.js's compiler finds the chunk. **`core:layout-group` is the one exception** — it has no registry entry because it has no UI of its own; `WidgetZone` special-cases its `typeId`, drawing its children inside a nested flex container.

A core module can also register a widget type for a feature it owns, through the same `registerType` call, with its own module id as the owner. The tools module registers `tools:stake-calculator` this way so CMS pages can embed the calculator (see the [Tools README](../tools/README.md#tool-pages-served-by-the-cms)). Its renderer goes in `widgets.core.ts` like any core type, because the generated file only holds plugin components.

## Single-level grouping

An operator can group widgets inside a zone by placing a `core:layout-group` container and nesting other widgets in it, giving that subset its own flexbox arrangement (a row of widgets inside a column zone, say) without a new zone or render site. Nesting is intentionally **one level deep**: a container is always top-level, and a child is always a leaf.

A child points at its container through the placement `parentId`. `WidgetsService` enforces the contract on create/attach — the parent must exist, be a `core:layout-group`, and be top-level; a layout group can never itself be nested — and forces the child into the parent's zone with an empty route filter so the container alone governs where the group renders (`InvalidParentPlacementError` → HTTP 400 otherwise). Deleting a container calls `IPlacementService.detachChildrenOf(id, routes)`, relocating its children back to the zone (`$unset parentId`) so operator-configured widgets survive. A child with an empty route filter also adopts the container's `routes`. It is stored empty because the container decided which pages the group appeared on, and an empty filter on a top-level row means every route — so copying the filter across is what stops a deleted container from publishing that child site-wide.

A child that carries a filter of its own keeps it. `findByRoute` applies the child's filter as well as the container's while the row is nested, so a child scoped `/markets/btc` inside a `/markets/**` container renders on one page only; overwriting it with the container's filter would widen the row rather than preserve it. Intersecting the two is not an option: patterns are exact, trailing `/*`, or trailing `/**`, and an empty intersection cannot be written down, because `routes: []` already means every route.

New rows can no longer reach that shape. `updatePlacement` throws `RouteFilterOnNestedPlacementError` (HTTP 400) when a patch supplies a non-empty `routes` and leaves the row nested once it applies, since the filter would be stored and then ignored. The test is where the patch leaves the row rather than which fields it names, so it catches all three shapes: `routes` sent on its own for an already-nested row, `routes` sent with the row's current `parentId` echoed back (what a client PATCHing a full representation does), and `routes` sent with a new `parentId` that attaches the row. The supported way to scope a nested row is to detach it in the same patch, sending `parentId: null` alongside the filter. The inheritance rule above still applies to rows written before the guard existed.

`createPlacement` still forces `routes: []` when a `parentId` is given, so a filter stated at create time is silently discarded rather than refused. That is the one remaining place where the two paths disagree.

A row can also leave a container one at a time, through `PATCH` with `parentId: null`. That path carries the same risk and gets the same treatment in `WidgetsService.updatePlacement`: the row adopts its former container's `routes` only when it has no filter of its own, and a filter stated in the same patch wins over both. A row that was already top-level is left alone, because an empty filter there genuinely does mean every route.

The container's `instanceConfig` *is* an `IZoneLayoutConfig`; its data fetcher echoes the normalized config as the widget `data`, and `WidgetZone` styles the nested flex container from it. At SSR, `PlacementResolver` fetches placements flat, then assembles a two-level tree: each child is nested under its container's `IWidgetData.children` (sorted by the child's `order`), only top-level items are returned, and a child whose container did not resolve (disabled / route-filtered / failed) is dropped as an orphan — the same silent-skip discipline as an unregistered type.

**Per-child relative width.** Each child carries an optional `layoutWeight` (a placement field, sibling of `order` — *not* `instanceConfig`). The renderer applies it as a `flex-grow` weight against a zero basis, so children with weights `2` and `1` split a row two-thirds / one-third regardless of content. Absent means auto width — unchanged from before the field existed. Operators set it from the per-row width dropdown under the group (and on top-level zone rows), since width is a property of how the container arranges its children, not of any one widget type.

Auto width means the width of the widget's content, and a widget whose root sets `container-type: inline-size` has none: that containment makes the browser ignore its contents when measuring it, so it would measure zero wide and its content would spill out of the zone. `WidgetZone.module.scss` therefore sets `contain-intrinsic-inline-size: var(--widget-intrinsic-width)` (640px by default, from `semantic-tokens.scss`) on every item's direct child, which gives such a widget a starting width that still shrinks in a narrower zone. The rule has zero specificity, so a widget can set its own value on its root, and an operator can override `--widget-intrinsic-width` in a zone's or placement's custom CSS.

**Responsive collapse.** A row layout (zone or group) can collapse to a stacked column below a chosen breakpoint via `IZoneLayoutConfig.collapseBelow`. The mechanism is a container query, not a viewport media query: a flex container cannot query its own width, so `WidgetZone` wraps each container in a layout-neutral element that establishes `container-type: inline-size`, and the inner flex container carries a `.collapse_*` class whose `@container` rule flips it to a column and resets weighted children to natural width once the wrapper is narrower than the breakpoint. Measuring the container's own width means a group nested in a narrow sidebar collapses independently of one spanning the page. `never` (the default) never collapses.

**Per-zone flexbox layout.** Every zone renders as a CSS flex container; placed widgets are flex items. The arrangement (direction, justify, align, wrap, gap) is an `IZoneLayoutConfig` an operator sets per zone from `/system/widgets` and the `WidgetZone` renderer applies via inline CSS custom properties (gap maps to `--gap-*` tokens). Overrides persist in `module_widgets_zone_layouts`; a zone with no row uses a default derived from its descriptor's coarse `layout` hint (`vertical` → stacked column, so untouched zones look unchanged). `WidgetsService.listZones()` merges the override (else the default) into each zone's `layoutConfig`, and `/api/widgets` returns a `zoneId → layoutConfig` map so SSR applies layout without a second call.

## Custom CSS

Zones and placements each carry an optional `customCss`. The frontend injects it verbatim into a `<style>` tag, wrapped in a rule for one element: `[data-zone="<zoneId>"] { … }` for a zone and `[data-placement-id="<placementId>"] { … }` for a placement. `WidgetZone` writes `data-placement-id` on each item from `IWidgetData.placementId`, which the resolver fills from the placement's id. The type id in `data-widget-id` could not serve, because two placements can share a type.

The two differ in what they accept. Zone CSS is declarations only, because it shapes the zone's own flex container. Placement CSS also accepts nested rules such as `a { … }`, because the elements an operator wants to style, a menu's links for example, sit inside the widget. Native CSS nesting resolves every nested rule relative to the wrapper, so the CSS stays scoped to the placement.

`ScopedCssValidator` checks both before they are stored, and its rules are what make injecting the text safe. It refuses the literal `</style` sequence, which the HTML parser treats as the end of the style element even inside a CSS comment. It parses the CSS with PostCSS and refuses anything at the top level other than the wrapper rule, which is what a `} body { … }` breakout produces. It refuses any at-rule except `@media`, `@container`, and `@supports`, so `@import` cannot pull CSS from another origin. The scope is a convenience rather than a sandbox: only administrators can save this CSS, and they can already write unscoped CSS in a theme, so a nested selector that reaches outside the placement is allowed, whether it reaches a sibling (`& + *`) or, through a negation, most of the page (`:not(&)`). A `url()` in a declaration is not refused either.

Widget class names carry a build hash, so CSS aimed inside a widget should match on the stable start of the class name, as in `[class*="MenuNav_tab"]`, or on an element name.

## SSR Resolution

`PlacementResolver` (called via `widgets.fetchWidgetsForRoute(route, params, language, visitor)`) runs at every page render, split into a cached step and a per-request step as the [Route Cache](#route-cache) section describes: queries enabled placements matching the route via `placementService.findByRoute`, looks up each type's `defaultDataFetcher` in the widget-type registry, invokes each fetcher with `(route, params, { id, instanceConfig, language })` where the third arg carries the placement's id, operator-editable instance config, and the page's language (`en` on English pages; a fetcher whose content is translated, such as the blog's recent posts, serves that language and every other fetcher ignores it), runs them in parallel under a 5-second per-fetcher timeout, validates JSON-serialisability via round-trip, sorts by `(zoneId, order)`, and returns the `IWidgetData[]` bundle the frontend embeds. The resolver substitutes `{}` for `instanceConfig` when a placement carries no overrides, so fetchers can read keys without null-guarding every access.

Failures within a fetcher are logged and the widget is omitted — they never propagate out. Placements whose `typeId` is unregistered (e.g. plugin disabled) are silently skipped, leaving the rest of the route's widgets unaffected.

### Route Cache

`fetchWidgetsForRoute` does not resolve on every call. Every page render calls it twice (root layout and page), and a single client requesting pages quickly would otherwise repeat the placement query and every data fetcher each time, so `WidgetRouteCache` holds each route's prepared result for 5 seconds. The key is the route plus `params` plus the page language, so an English and a Chinese render of one route never share a result. Concurrent requests for a route share one resolution, a failed resolution is not stored, each caller receives its own copy, and the cache holds at most 200 routes.

Resolution runs in two steps so the cache never holds anything that depends on the visitor. `PlacementResolver.prepareRoute` runs the placement query and the fetchers of ordinary types, and its result, an `IPreparedRoute`, is what the cache stores. `completeRoute` then runs on every call: it runs the fetchers of types registered with `perVisitor: true`, passing the `IWidgetVisitor` built from the request, and assembles the widget tree. An ordinary fetcher never receives the visitor, which is what keeps its cached result safe to serve to everyone.

The two steps share one 5-second budget per request. `WidgetsService.fetchWidgetsForRoute` sets a deadline before the cache lookup and passes it to `completeRoute`, which limits each per-visitor fetch to the time left. The frontend's `fetchWidgetsForRoute` abandons the whole request after 6 seconds and renders no widgets at all, so giving each step its own 5 seconds would let one slow fetcher in each step blank the page. With the shared deadline, a slow shared step costs only the per-visitor widgets.

### Per-Visitor Types

A type registered with `perVisitor: true` is for data that depends on who is visiting, such as whether the visitor's country may see a referral link. Its fetcher receives a fourth argument, `IWidgetVisitor`: the request's headers without `cookie`, `authorization`, or `x-admin-token`, and the address Express resolved. `GET /api/widgets` builds it from the request (`toWidgetVisitor` in `src/backend/api/routes/widget.router.ts`). On a server render the headers are the ones the frontend forwards on the visitor's behalf, listed in `VISITOR_REQUEST_HEADERS` in `src/frontend/lib/pickVisitorHeaders.ts`, which include `cf-ipcountry`, `x-client-region`, and `cf-ray`; on the browser's own refetch they are the browser's. The object has the shape of `Pick<IHttpRequest, 'headers'>`, so it can be passed to `ISanctionsService.resolveRequest`. A caller that resolves without a request passes no visitor, and the fetcher must then render for an unknown visitor.

A per-visitor fetcher runs on every page render, so keep it cheap. The type is never embeddable: `defineWidgetType` sets `embeddable` false for it and throws when a registration asks for both.

`WidgetsService` clears the cache on every write that changes what a route resolves to: placement create, update, delete, and restore-defaults, `registerType` (and its disposer), `registerWidget`, and `unregisterAllForOwner`. Operator edits therefore render on the next request. What can be up to 5 seconds old is the data a fetcher returns — the latest block, recent activity, a newly published post — in server-rendered HTML; widgets with live updates correct it after hydration. The cache is per process, so a write on one backend instance does not clear another instance's cache until it expires.

## Embedded widgets

An author can place a widget inside a CMS page or blog post body, rather than in a zone, by writing a fenced code block whose language is `widget`:

````markdown
```widget
{ "type": "core:world-clocks", "config": { "zones": [{ "timeZone": "Asia/Shanghai", "countryCode": "CN" }] } }
```
````

The page editor on `/system/pages` and the post editor on `/system/blog` have an **Insert widget** button that writes the block from a form built from the type's `configSchema`, the same form the placement editor uses. The shared markdown renderer stores the block as an empty `<tr-widget>` placeholder ([Markdown README](../markdown/README.md#embedded-widgets)), so the stored HTML never holds widget data.

**Resolution happens per request.** The content endpoint serving the body (`GET /api/pages/:slug/render`, and the blog's `GET /posts/:slug`) calls `resolveEmbeds(html, { route, params, language })` and returns the result as `embeds` beside the HTML. `EmbedResolver` reads the placeholders with `splitWidgetEmbeds` and returns one entry per placeholder, in order, so the frontend pairs placeholder *n* with `embeds[n]`. Each embed runs its type's fetcher through `runWidgetFetcher`, with the page's route and language and a placement context whose `id` is `embed-<n>`. The entry is an `IWidgetData` with `zone: 'embed'`, `order: n`, and no placement id, title, or custom CSS.

**Every embed is checked again on every resolve**, because page authors include AI tools and other non-curators whose drafts only a curator reviews:

| Check | When it fails |
|-------|---------------|
| The type is registered | `null`; debug log. Usually a disabled plugin, and the embed returns when it is re-enabled. An embed written with `"required": true` takes its whole page down instead; see below |
| The type's `embeddable` is true | `null`; warning |
| The settings pass the type's `configSchema` through `InstanceConfigValidator` | `null`; warning listing the fields |
| The body holds at most `MAX_EMBEDS_PER_BODY` (20) embeds | `null` for each one past the limit; one warning |
| The fetcher returns JSON-safe data within 5 seconds, and not a bare `null` | `null`; error log, the same as a placed widget |

**A required embed withholds its page.** An embed may carry `"required": true` beside `type` and `config`, which the Insert widget dialog writes when its **Required** switch is on. The resolver itself ignores the flag and returns `null` for a missing type as usual; the pages module reads it from the rendered HTML with `listRequiredWidgetTypes` and treats a page whose required type is unregistered as missing, so a page built around a disabled plugin's widget answers 404 instead of showing an empty space. `parseWidgetEmbed` keeps the flag only when it is exactly `true`, and `encodeWidgetEmbed` writes it only when set, so optional embeds store the same placeholder they always have. The blog does not apply the rule. See [Required Embeds](../pages/README.md#required-embeds).

**`embeddable` defaults to true.** A type opts out with `embeddable: false` on `registerType`/`registerWidget`. Core sets it false on `core:raw-html`, which renders markup from its settings and must stay operator-only, on `core:layout-group`, which has no component, and on the site chrome types `core:auth-button`, `core:site-logo`, `core:main-menu`, `core:language-switcher`, and `core:tab-bar`. The widget-types snapshot carries `embeddable`, and the Insert widget picker lists only embeddable types.

`resolveEmbeds` is not cached. The frontend fetches a CMS page render with a 60-second revalidation, so a page's embeds resolve at most once a minute per frontend instance and their SSR data can be that old. The blog's post fetch is `no-store`, so a post's embeds resolve on every view; each fetcher is still bounded by the 5-second limit and the 20-embed cap. Widgets with live updates correct their SSR data after hydration. An embed's fetcher receives no visitor, and the page render that carries it is cached by the frontend for every visitor alike, so a [per-visitor type](#per-visitor-types) cannot be embedded.

## Instance-Config Schema Validation

Widget types may declare `configSchema` (JSON Schema Draft 7) on registration. The placement admin API compiles each declared schema once via AJV (`InstanceConfigValidator`, shared with the embed resolver) and validates `instanceConfig` against it on every create and patch. Schema-invalid bodies return 400 with `{ error, errors: [{ path, message }] }`; widget types without a schema fall through to the existing shape-only "plain object" guard. The validator cache is keyed on the schema reference (WeakMap), so re-enabling a plugin mints a fresh descriptor and a fresh compiled validator without explicit invalidation.

Consumers retrieve the schema for an arbitrary `typeId` via `IWidgetsService.getTypeConfigSchema(typeId)` — the controller's single touchpoint into the type-side contract. Adminship still flows through `IWidgetsService`; the registry stays internal to the module.

## Admin Editor

`/system/widgets` is organised around a page. The operator picks a page from the `main` menu namespace (read server-side from the admin view, `GET /api/menu/manage`, so pages hidden from navigation are still offered while disabled ones are skipped), a route pattern a placement already uses, or a path they type; the board then shows every zone with the rows that resolve on that page, using a client-side mirror of `routeMatches`. "Every page" is the default and shows site-wide rows only. Rows placed in a zone that belong to other pages are never hidden: each zone lists them under a disclosure so an operator can always find a row they placed. The board draws one section per track and leaves out a track with no zones, such as admin pages today, even though `GET /api/admin/system/zones` still returns it. A zone with nothing on the selected page shows a one-line dashed outline as its drop target.

The left column holds the page picker and the widget library, which lists every registered type with its description and placement count. It stays in view while the board scrolls, and once the editor is 768px wide or narrower the two columns become one, with the library first. A library entry is dragged onto a zone, a gap between rows, or a layout group, or added with its button; either gesture opens the editor panel (a `SlideOver`) with the type and destination pre-filled, and the row is created only when the panel is saved, because types with required settings would fail a blind create. A new row lands where it was dropped: it is created with a provisional `order` just below its anchor, then the list is renumbered through the same move engine drag-drop uses.

The panel's Where it shows section also holds the **Screens** control (All screens, Desktop only, Mobile only), which writes the placement's `showOn`.

Each zone card carries a layout strip: a miniature flex container driven by the zone's `layoutConfig` and each row's `layoutWeight`, drawing only the rows that would render on the selected page. It exists because arrangement, gap, and width were otherwise invisible until the live page was visited. Clicking a block opens that row in the panel.

The server entry (`app/[lang]/(site)/(core)/system/widgets/page.tsx`) fetches zones, types, placements, the `main` menu, and the `widgets` submenu with the visitor's cookies forwarded, so the first paint carries real data. The client keeps the snapshot current by refetching on `widgets:placements-update`.

### How the Placement Form Renders a Schema

The editor panel builds its Settings section from the schema, so the schema is also the widget's admin form. `title` is the field label (a missing title is sentence-cased from the key) and `description` is the help text under the control. The control is chosen from the property:

| Property shape | Control |
|---|---|
| `boolean` | Switch with the description beside it |
| `enum` of 2–4 short members that is required or has a `default` | Segmented control showing every choice |
| any other `enum` | Dropdown; an optional enum with no default gets a blank "Default" option |
| `integer` / `number` | Numeric input honouring `minimum`, `maximum`, and integer step |
| `string` with `format: WIDGET_ICON_FORMAT.name` (`lucide-icon`) | Icon picker button; the placements API registers the format, so it also rejects a value that is not a PascalCase icon name |
| `string` with `format: WIDGET_IMAGE_FORMAT.name` (`image-url`) | Image preview with Choose and Remove buttons, opening the platform file picker; with no files provider enabled, a URL text input instead. The placements API registers the format, so it rejects anything but a root-relative path or an absolute http(s) URL, including `//host`, `javascript:`, `data:`, and values containing whitespace |
| `string` with `format: WIDGET_MENU_NAMESPACE_FORMAT.name` (`menu-namespace`) | Dropdown of the namespaces `GET /api/menu/namespaces` returns, fetched when the editor opens; a text input if that list cannot load. The placements API registers the format, so it rejects anything but lowercase letters, digits, and hyphens starting with a letter, up to 64 characters |
| `string` with `contentMediaType`, or `maxLength` over 200 | Multiline textarea |
| any other `string` | Single-line input |
| `array` of scalars or of flat objects | Repeatable rows with add and remove; object items lay their fields side by side |
| nested `object`, arrays of arrays | Not rendered; editable only through the raw JSON view |

Enum members that are CSS keywords or token names (`flex-start`, `space-between`, `heading-md`, `sm`) are shown with plain-English labels; the persisted value is unchanged. `core:layout-group` is special-cased: its settings render through the same preset-driven layout editor the zone panel uses. The schema helpers live in `src/frontend/modules/widgets/lib/configSchema.ts`.
