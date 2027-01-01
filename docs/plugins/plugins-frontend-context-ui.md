# Plugin Frontend Context — UI and Layout

`context.layout`, `context.ui`, `context.charts`, `context.system`, and the identity/modal/toast hooks. Source of truth: `packages/types/src/plugin/IFrontendPluginContext.ts`.

## Why Inject Components

Plugins live in `src/plugins/`. Importing from `src/frontend/` crosses the workspace boundary, breaks Next.js module resolution, and couples plugins to app internals. Context injection mirrors the backend `IPluginContext` pattern.

Layout components carry typed props — `<layout.Stack gap="md">` fails compilation if `gap` is wrong; the equivalent `.stack--md` class fails silently.

## Context Shape

```typescript
interface IFrontendPluginContext {
    pluginId: string;              // Used internally for namespacing events and API routes
    layout: ILayoutComponents;     // Page, PageHeader, AdminPage, Stack, Grid, Section, SubMenu
    ui: IUIComponents;             // Card, Panel, EmbeddedContent, FigureList, Badge, Button, CopyButton, IconButton, Switch, Input, Field, Skeleton, Spinner, IconSpriteScope, SpriteIcon, ClientTime, Tooltip, TronAddress, TronContractAddress, TronTransactionId, IconPickerModal, Table family, Link, Pagination
    charts: IChartComponents;      // LineChart, BarChart, PriceRail, Sparkline
    system: ISystemComponents;     // SchedulerMonitor, CollectionBrowser, ClickHouseTableBrowser, SystemLogsMonitor, AiToolSchemaView (admin)
    api: IApiClient;               // get/post/put/patch/delete
    websocket: IWebSocketClient;   // socket + auto-prefixed helpers
    useUser: () => IPluginUserState;
    useSignInDialog: () => (options?: { message?: string }) => void;
    useModal: () => { open, close, closeAll };
    useToast: () => { push, dismiss };
}
```

## Layout (`context.layout`)

Page structure. Use these for all structural markup.

| Component | Props | Purpose |
|-----------|-------|---------|
| `Page` | `children`, `className?` | Page-level grid with responsive gap |
| `PageHeader` | `title: ReactNode`, `subtitle?: ReactNode`, `children?`, `className?` | Page title section (title accepts ReactNode for skeletons) |
| `AdminPage` | `title: ReactNode`, `subtitle?: ReactNode`, `actions?`, `children` | The shell of an admin page: the header, then the children one stack gap apart — see below |
| `Stack` | `gap?: 'sm'\|'md'\|'lg'`, `direction?: 'vertical'\|'horizontal'`, `children`, `className?` | Flex container with gap |
| `Grid` | `gap?: 'sm'\|'md'\|'lg'`, `columns?: 2\|3\|'responsive'`, `children`, `className?` | Grid layout |
| `Section` | `gap?: 'sm'\|'md'\|'lg'`, `children`, `className?` | Spaced content section |
| `SubMenu` | `namespace`, `items: ISubMenuItem[]`, `activeUrl?`, `onSelect?: (item) => void`, `ariaLabel?` | In-page tab row backed by the menu service — see below |

### AdminPage — The Admin Page Shell

Render every plugin admin page in `layout.AdminPage` rather than placing `PageHeader`, `SubMenu`, and the panel directly in `layout.Page`. `Page` spaces its children by the page gap, which is meant for separating page sections, so a header placed there sat 36px from its own tabs while core admin pages leave 12px. `AdminPage` renders the header and then its children one stack gap apart, the way every core admin page does. `actions` places small controls or a status badge beside the title. Put anything the page shows above its tabs, such as a summary, first among the children. Its props are declared once as `IAdminPageProps` in the types package.

```tsx
<layout.AdminPage title="My Plugin" subtitle="What the page manages">
    <layout.SubMenu namespace="my-plugin" items={submenuTree} activeUrl={activeUrl} onSelect={selectTab} />
    {tab === 'settings' && <SettingsPanel />}
</layout.AdminPage>
```

### SubMenu — In-Page Tab Navigation

This is the recommended way to build a plugin's internal navigation: the tab row on a single-page admin surface (query / history / tools / settings and the like). The alternative — a hand-rolled `<button>` array with local `activeTab` state — works but is dead-end UI. Backing the row with the menu service instead inherits per-user gating, ordering, live refresh, and runtime extensibility: another plugin can contribute a tab into your row by registering a node. `SubMenu` is the cross-workspace-safe wrapper over the core navigation component; plugins cannot import that component directly, so consume it here.

The flow has three steps. **Register** each tab as a leaf node in the plugin's *own* menu namespace (not `main`) during a backend lifecycle hook, memory-only, setting `requiresAdmin` yourself — the namespace sits outside the System container, so nothing forces the gate for you. **Fetch** that namespace tree SSR-first in the page's `serverDataFetcher` so it arrives as a prop (no loading flash). **Render** the row with `SubMenu`, providing `onSelect` to drive `activeTab` and `activeUrl` to highlight the current tab. Omitting `onSelect` makes the tabs ordinary navigation links instead.

Place the row where it is stretched across the page: in `layout.AdminPage` on an admin page, or directly in `layout.Page`, a `Stack`, or a `Section`. The row is a size container that takes its width from its host, so a wrapper that sizes to its content leaves it zero wide. On a narrow screen the tabs drop their icons, and when they still do not fit the row folds into "More" while keeping the tab named by `activeUrl` visible. See [Submenu Pattern](../../src/backend/modules/menu/README.md#submenu-pattern-namespaced-tab-rows).

```tsx
// Backend (plugin init): register tabs in the plugin's own namespace.
context.menuService.subscribe('ready', async () => {
    await context.menuService.create({
        namespace: 'ai-assistant',
        label: 'Query',
        url: '/system/plugins/ai-assistant?tab=query',
        icon: 'Search',
        order: 0,
        enabled: true,
        requiresAdmin: true // caller owns gating outside the System subtree
    });
    // ...history, tools, settings
});

// Frontend (client page): render the SSR-fetched tree as in-page tabs.
const { layout } = context;
const [tab, setTab] = useState('query');
<layout.SubMenu
    namespace="ai-assistant"
    items={submenuTree}
    activeUrl={`/system/plugins/ai-assistant?tab=${tab}`}
    onSelect={(item) => setTab(tabKeyFromUrl(item.url))}
/>
```

## UI (`context.ui`)

| Component | Props |
|-----------|-------|
| `Card` | `tone?: 'default'\|'muted'\|'accent'`, `padding?: 'sm'\|'md'\|'lg'`, `elevated?`, `className?`, `style?`, `children?` |
| `Panel` | `title: ReactNode` (required), `titleAs?: 'h2'\|'h3'\|'h4'`, `meta?`, `actions?`, `tone?: 'default'\|'muted'`, `id?`, `className?`, `children?` |
| `FigureList` | `rows: IFigureListRow[]` (required; each `{ key, label, value, unit?, note?, tone?: 'default'\|'success'\|'warning' }`), `label?`, `columns?: 'auto'\|'single'`, `className?` |
| `Badge` | `tone?: 'neutral'\|'info'\|'success'\|'warning'\|'danger'`, `title?`, `className?`, `children?` |
| `Skeleton` | `width?`, `height?`, `className?`, `style?` |
| `Spinner` | `size?` (px, default 18), `label?` (announced to screen readers; omit inside a control that already says it is busy), `className?`. `Button` with `loading` shows one already |
| `IconSpriteScope` | `icons` (required; the Lucide icon components the children draw many times), `children?` |
| `SpriteIcon` | `icon` (required; a Lucide icon component such as `Send`), `size?` (px, default 24), `className?`, `style?`, `aria-label?` |
| `Button` | `variant?: 'primary'\|'secondary'\|'ghost'\|'danger'\|'warning'`, `size?: 'xs'\|'sm'\|'md'\|'lg'`, `loading?`, `icon?: ReactNode`, `disabled?`, `onClick?`, `type?`, `aria-label?`, `className?`, `children?` |
| `CopyButton` | `value: string` (required), `label?`, `copiedLabel?`, `resetMs?`, `variant?`, `size?`, `disabled?`, `type?`, `aria-label?`, `className?` |
| `IconButton` | `variant?: 'ghost'\|'primary'\|'danger'\|'success'`, `size?: 'sm'\|'md'\|'lg'`, `onClick?: (event) => void`, `disabled?`, `title?`, `type?`, **`aria-label` (required)**, `className?`, `children?` |
| `Switch` | `on: boolean`, `onChange: (next) => void`, `onClick?: (event) => void`, `size?: 'xs'\|'sm'\|'md'\|'lg'`, `disabled?`, `title?`, `type?`, `label?`, **`aria-label` (required without `label`)**, `className?` |
| `SegmentedControl` | `options: ReadonlyArray<{ id: string; label: ReactNode; disabled?; ariaLabel?; title?; controls?; onSelect?: (id) => void }>`, `value: string`, `onChange?: (id) => void`, **`label` (required group aria-label)**, `variant?: 'group'\|'tablist'`, `disabled?`, `reselect?`, `className?` |
| `Input` | `value?`, `onChange?`, `onKeyDown?`, `placeholder?`, `disabled?`, `required?`, `variant?: 'default'\|'ghost'`, `size?`, `invalid?`, `type?`, `min?`, `max?`, `step?`, `id?`, `name?`, `aria-label?`, `aria-describedby?`, `className?` |
| `Field` | `children` (the control, required), `label?`, `hint?`, `error?: string \| string[]`, `required?`, `inline?`, `htmlFor?`, `className?` |
| `ClientTime` | `date: Date \| string \| null \| undefined`, `format?: 'time'\|'datetime'\|'date'\|'relative'\|'short'`, `fallback?` |
| `Tooltip` | `content: string`, `children: ReactNode`, `placement?: 'top'\|'bottom'` |
| `TronAddress` | `address: string` (required), `label?`, `className?` |
| `TronContractAddress` | `address: string` (required), `label?`, `className?` |
| `TronTransactionId` | `txId: string` (required), `className?` |
| `IconPickerModal` | `selectedIcon?`, `onSelect: (iconName) => void`, `onClose: () => void` |

`IconSpriteScope` and `SpriteIcon` are for a list or table that draws the same icons in every row. A Lucide icon writes its whole drawing into the server-rendered HTML each time it appears, so a long list repeats the same markup hundreds of times. Wrap the list in `ui.IconSpriteScope` with the icons it repeats, and draw each of those with `ui.SpriteIcon` instead of rendering the Lucide component. The scope writes each icon into the page once and every `SpriteIcon` inside it refers to that copy. Outside a scope the icon is drawn in full, so a component using `SpriteIcon` looks the same wherever it is placed. Declare the `icons` array outside the component, and place the scope around the whole `ui.Table` or list, never inside it. A `SpriteIcon` takes no stroke width, stroke colour, or fill, so render the Lucide icon directly where one is needed. Their props are declared once as `IIconSpriteScopeProps` and `ISpriteIconProps` in the types package. See [ui-icons-and-feedback.md](../frontend/ui/ui-icons-and-feedback.md#an-icon-repeated-many-times-on-one-page).

`CopyButton` wraps `Button` to copy `value` to the clipboard on click, briefly swapping to a confirmation state (`copiedLabel`) for `resetMs`. Use it instead of hand-rolling `navigator.clipboard` — it owns the async-clipboard call, the non-secure-context fallback, the confirmation timing, and `event.stopPropagation()` so it is safe inside a clickable row. Provide `label` for a text+icon button; omit it for icon-only and set `aria-label` so the action is still announced. Set `type="button"` when placing it inside a `<form>` to avoid submitting the form.

`IconButton` is for inline row actions where a bordered `Button` would dominate. `aria-label` is required because there's no visible text. The click handler receives the full event so plugin code can call `event.stopPropagation()` to avoid firing an enclosing row's click handler.

`Switch` carries `role="switch"` + `aria-checked` so assistive tech reads it as a toggle. The optional `onClick` runs before `onChange` — calling `event.preventDefault()` vetoes the toggle; `event.stopPropagation()` keeps the click off an enclosing row. Give a switch that stands on its own a `label`, which draws the words beside the icon inside the button, so a wrapping row never separates them and clicking the words flips the switch; `aria-label` is then optional. Do not place a `Switch` beside a separate `<span>` of text, which is how labels ended up on a different line from their switches. For a switch with guidance under it, wrap an icon-only switch in `<ui.Field inline label hint>`.

`SegmentedControl` is the chart-toolbar toggle row — time window, metric, chart view, data source. Use it instead of hand-rolling buttons over the `.segmented-control` class: it owns the active-state ARIA (`aria-pressed`, or `role="tab"` + `aria-selected` under `variant="tablist"`) and arrow-key traversal. It is fully controlled and holds no state, so it is SSR-safe. A click on the already-active segment is ignored unless `reselect` is set, so `onChange` can call a refetch directly. Per-option `onSelect` handles the mixed group — a metric segment that pins a rotation timer beside a window segment that refetches.

`Field` is how a plugin attaches a label and a validation message to a control. Wrap the control in it and pass `error` — a string, or an array to list every fault so a value with two problems is fixed in one edit — and `Field` renders the message and clones the control to add `aria-describedby` pointing at it. That association is the part a hand-rolled message block reliably leaves out, which is how an explanation ends up visible on screen and never announced. `hint` carries standing guidance and is hidden while an error stands, so only one line ever applies. Set `invalid` on the control itself for the danger border and `aria-invalid`; the two are separate because a field can carry a message about something other than that control's own value. Pass `inline` for a `Switch`: the label and the switch share one row, the switch keeps its own width, and the hint goes underneath.

`TronAddress` and `TronTransactionId` are the canonical renderers for the two identifiers every TRON surface shows. Both are compact monospace chips that truncate, put the full value in a tooltip, and carry exactly one icon: a wrench that is always shown. Its menu starts with copying the value and opening it on Tronscan. The address chip adds the public tool pages that accept an address and, for admins, a tag editor, and displays a pre-resolved `label` in place of the truncation; the transaction chip has no further entries, since no tool page consumes a transaction id. Neither has a switch for the wrench or its entries, so a value offers the same actions on every page. Use them instead of hand-truncating a value or hand-building an explorer anchor — that is how the codebase ended up with a dozen private copies of the Tronscan URL and out-arrow links that showed the reader no identifier at all. Both render synchronously from their prop, so they are SSR-safe.

`TronContractAddress` is `TronAddress` for a smart contract, with the same props. Use it for a token contract, a DEX router, or an observer's `contract_address`. Its menu's Tronscan entry opens the contract page instead of the address page, and its tools menu offers only the tool pages that accept a contract, so a reader is never sent to the Signature Verifier or Address Origins for an address those tools cannot answer about. The tag editor is still in the menu for admins, and tags are shared with `TronAddress` because both are keyed by the address string. Unlike `TronAddress`, it shows no warning marker for a sanctions or freeze tag. The marker warns against sending funds to an address, and this chip names a contract, usually a token. The USDT contract is itself on Tether's blacklist, so the marker would otherwise sit beside every mention of USDT. When a contract is a party to the transfer or action you show, render it with `TronAddress` so the marker appears.

`Panel` is one titled section of a data page as a single card: the title, a muted `meta` line for context the whole section shares, and `actions` such as a pager sit on one header row, and the content follows with no second box inside it. `FigureList` lays many figures out as label-and-value rows, the way a statement reads, and is the right choice over `StatGrid` with `StatTile` once a section holds more than a handful of figures. The two are usually used together. Their props are declared once as `IPanelProps`, `IFigureListProps`, and `IFigureListRow` in the types package. See [component-panel.md](../frontend/react/component-panel.md) and [component-figure-list.md](../frontend/react/component-figure-list.md).

`ClientTime` is the canonical fix for SSR/client timezone hydration mismatches — never call `new Date().toLocaleString()` directly. Prefer `format="relative"` ("2m ago") for a column of closely-spaced events, where repeating the same absolute date down every row spends the widest column on its least useful value; `format="short"` is the compact absolute form.

### Table Family

Six related components matching the `/system/*` admin tables. Compose them to inherit the same visual treatment plugins see on the system plugins page.

| Component | Props |
|-----------|-------|
| `Table` | `variant?: 'default'\|'compact'`, `stickyHeader?`, `className?`, `style?`, `children?` |
| `Thead` | `className?`, `children?` |
| `Tbody` | `className?`, `children?` |
| `Tr` | `hasError?`, `isExpanded?`, `onClick?`, `className?`, `children?` |
| `Th` | `width?: 'auto'\|'shrink'\|'expand'`, `numeric?`, `colSpan?`, `rowSpan?`, `className?`, `children?` |
| `Td` | `muted?`, `numeric?`, `colSpan?`, `rowSpan?`, `className?`, `children?` |

`Tr.hasError` applies the error surface tone; `Tr.isExpanded` renders the muted "details drawer" background. A `Tr` with `onClick` also takes keyboard focus and runs the click on Enter or Space, and on such a row `isExpanded` (`true` or `false`) becomes `aria-expanded`; leave `isExpanded` unset on a clickable row that opens something other than its own details. `Th.width="shrink"` sizes a column to its widest value on one line (good for dates, status badges, and action buttons), and the column's cells do not wrap, so leave it off a column whose text should wrap; `"expand"` forces it to fill remaining space. `Td.muted` dims secondary metadata. `Table.stickyHeader` pins the header row inside a scroll box bounded to `--table-sticky-max-height` (70vh default) — use it on any table long enough to scroll its own column labels out of view. While a stacked table's rows are stacked, the box lets go and the entries scroll with the page. Set `numeric` on a `Th` **and** every `Td` beneath it for quantities read down a column: it right-aligns and renders tabular figures so values line up on their least significant digit. Leave it off for text, addresses, and dates.

### Pagination (`ui.Pagination`)

| Component | Props |
|-----------|-------|
| `Pagination` | `total`, `pageSize`, `currentPage` (from 1), `onPageChange: (page) => void` (all required), `siblingCount?` (default 1), `className?` |

The core pager: previous and next buttons and a window of page numbers, with long runs collapsed into an ellipsis. Use it for any list fetched one page at a time instead of drawing page buttons by hand. It renders nothing when everything fits on one page, so render it unconditionally, and it calls `onPageChange` only with a valid page different from the current one. On a compact admin page it drops its frame so it sits level with the other controls in a table footer. Its props are declared once as `IPaginationProps` in the types package.

### Links (`ui.Link`)

| Component | Props |
|-----------|-------|
| `Link` | `href: string` (required, already localized), `prefetch?: boolean` (default `false`), plus every standard anchor attribute (`className`, `rel`, `title`, `aria-*`, `onClick`, ...) and `children?` |

A plain `<a href>` reloads the whole site on every click: the HTML, the JavaScript start-up, the WebSocket connection, and on a translated page the full translation catalog. `Link` uses Next.js navigation instead, the way core's menus do, so only the new page's content is fetched. Its props are declared once as `ILinkProps` in the types package.

It renders a plain `<a>` in two cases, decided by `canNavigateInPage` in the types package. A link that leaves the site always does. So does a link whose target is in a different language from the current page, because changing language needs a full page load to switch `<html lang>`, the catalog, and the navigation together. That happens more than it sounds: on a Chinese page, `localize()` returns the English URL for a page that is not published in Chinese.

Build the href with `context.useLocalizedHref()` first. `Link` does not add the prefix, because localizing a URL that already carries one can double it. Prefetching is off by default because a long list, such as the blog archive, would otherwise send a burst of background requests that the per-visitor rate limit refuses; set `prefetch` only on a few links a visitor is likely to follow. Use it for links to pages, and keep plain `<a>` elements for files, feeds, and API routes.

```tsx
const localize = context.useLocalizedHref();
return <context.ui.Link href={localize(`/blog/${post.slug}`)}>{post.title}</context.ui.Link>;
```

## Charts (`context.charts`)

| Component | Props |
|-----------|-------|
| `LineChart` | `series: { id, label, data: { date, value, max?, count? }[], color?, fill?, legendValue? }[]`, `title?`, `actions?`, `yAxisFormatter?`, `xAxisFormatter?`, `tooltipDateFormatter?`, `showLegend?`, `emptyLabel?`, `height?`, `minDate?`, `maxDate?`, `yAxisMin?`, `yAxisMax?`, `className?` |
| `BarChart` | `series: { id, label, data: { date, value, metadata? }[], color?, legendValue? }[]`, `title?`, `actions?`, `mode?: 'normal'\|'widget'`, `yAxisFormatter?`, `xAxisFormatter?`, `showLegend?`, `emptyLabel?`, `height?`, `yAxisMin?`, `yAxisMax?`, `className?` |
| `PriceRail` | `ticks: IPriceRailTick[]`, `markers: IPriceRailMarker[]`, `formatValue: (value) => string`, `bandLabel`, `unit`, `label` (all required) |
| `Sparkline` | `points: ISparklinePoint[]` (each `{ x, value }`, ascending `x`) and `label` (both required), `className?` |

`Sparkline` is a miniature line chart with no axes, labels, or tooltip, for showing the shape of a change beside its figure. Its vertical scale is zoomed to the readings, so print the range or the change in text next to it. It fills its container's width, holds no state, and renders from SSR data.

`PriceRail` places listed values (ticks, such as a rate card's tiers) and observed values (markers, such as what buyers paid) on one linear scale, with the span from the lowest to the highest tick shaded. It knows nothing about units, so pass plain numbers in one unit and a `formatValue`. It holds no state and renders from SSR data. See [component-price-rail.md](../frontend/react/component-price-rail.md).

`minDate`/`maxDate`/`yAxisMin`/`yAxisMax` are fixed-axis overrides for sparse data — without them the chart auto-scales tightly. `LineChart` rounds its value axis out to ticks of 1, 2, or 5 times a power of ten, so every label is a round number and the line sits inside the axis; a `yAxisMin` or `yAxisMax` you pass is kept as given, with round ticks inside it. The label gutter widens for long labels, so a `yAxisFormatter` that writes full figures is never clipped, though a compact one (`22K`) leaves more width for the line.

`BarChart` renders grouped columns (one per series per shared category) and supports negative values below a zero baseline. `mode` selects density: `normal` paints axes, legend, and an interactive tooltip; `widget` strips chrome to bars and baseline for a compact widget-zone fit, defaulting `showLegend` to false. On both charts, `title` and `actions` share one header row — pass window/view toggles via `actions` to sit them beside the title instead of stacking a separate toolbar. Per-series `legendValue` annotates the legend only (not the tooltip), letting it act as a complete key such as a window total.

## System (`context.system`) — Admin Only

Core admin components for the tabs a plugin's admin page offers: Schedules, Database, Logs, and the parameter list on an AI Tools tab. Props are declared once in the types package — `ISchedulerMonitorProps`, `ICollectionBrowserProps`, `IClickHouseTableBrowserProps`, `ISystemLogsMonitorProps`, `IAiToolSchemaViewProps` — and `ISystemComponents` imports those declarations, so the table below describes them rather than restating them.

| Component | Props |
|-----------|-------|
| `SchedulerMonitor` | `jobFilter?: string[] \| (job) => boolean`, `title?`, `hideStats?` |
| `CollectionBrowser` | `prefix?`, `title?`, `allowEdit?` (default true), `allowDelete?` (default true), `collapsible?` |
| `ClickHouseTableBrowser` | `pluginId?`, `tables?` (exact names, for core modules; a plugin uses `pluginId`), `title?`, `hideWhenEmpty?`, `collapsible?`, `prefix?` (deprecated) |
| `SystemLogsMonitor` | `service?`, `title?` |
| `AiToolSchemaView` | `schema` — the `inputSchema` from an `IAiToolInfo` |

`AiToolSchemaView` fetches nothing. It lists each input parameter of one AI tool — name, type, whether it is required, its description, and any `enum` values, `default`, or `minimum`/`maximum` the schema declares — as one row of a two-column list, required parameters first, the same way the `/system/ai-tools` detail panel does, so a plugin that lists its own tools can show what a model may pass to each without keeping its own copy of that rendering.

There is **no `token` prop** on any of them. Admin authority is the visitor's Better Auth session cookie, so a passed token is silently ignored and gates nothing.

`SchedulerMonitor` renders job status, enable/disable controls, and schedule edits. Scope it with a predicate testing your job-name prefix (`(job) => job.name.startsWith('my-plugin:')`) rather than a fixed list such as `['my-plugin:refresh']`, so a job you register later appears without a matching edit here. It draws its own titled panel, so place it directly in the tab rather than inside a `ui.Card`. With a predicate, the rows drop the namespace every listed job shares, and the panel's meta line states it once. Pass `hideStats` when the strip of counts adds nothing beside the table; its counts cover only the jobs on screen.

`CollectionBrowser` lists MongoDB collections and pages their documents; `ClickHouseTableBrowser` does the same for ClickHouse tables and is read-only, because a ClickHouse delete is an asynchronous `ALTER TABLE` whose effect is not immediately visible. Both filter server-side, so a scoped page never receives another plugin's inventory. Scope the collection browser with `prefix="plugin_<id>_"`, and the table browser with `pluginId` — it derives the same prefix itself, which survives a rename that a hand-written string would not. Set `hideWhenEmpty` on the table browser when your plugin may store nothing in ClickHouse, so it renders nothing instead of an empty panel implying missing data.

A plugin that registers a scheduler job or owns storage must surface it here; see the rule in [frontend.md](../frontend/frontend.md#a-component-that-owns-schedules-or-storage-surfaces-them) and the wider treatment of these three components in [plugins-frontend-context.md](./plugins-frontend-context.md#admin-surfaces-contextsystem).

## User State (`context.useUser`)

Reactive identity hook. Avoids Redux coupling and inline freshness recomputation.

```typescript
interface IPluginUserState {
    userId: string | null;        // Better Auth account id; null when anonymous
    isLoggedIn: boolean;          // authenticated Better Auth session — primary gate
    isAdmin: boolean;             // account is in the `admin` group
    hasPrimaryWallet: boolean;    // account has a signature-proven primary wallet
    primaryWallet: string | null; // the proven primary wallet address, or null
    initialized: boolean;         // false until the session resolves
}
```

`isLoggedIn` mirrors the backend `isLoggedIn(req)` predicate — use it for login-only gates. `hasPrimaryWallet` mirrors `hasPrimaryWallet(req)`; use it for wallet-gated features, since a Better Auth account can be email/OAuth/passkey-only with no wallet. A present `primaryWallet` is always signature-proven — there is no separate verified/unverified distinction. See [system-auth.md](../system/system-auth.md).

`isAdmin` mirrors the backend `isAdmin(req)` predicate and reads the same `groups` array. Check it before calling an admin-only route (`/plugins/<id>/system/...`) from a component that renders for every visitor, such as a side-effect component, so anonymous visitors and ordinary users never send a request that can only return 401. These flags decide what the UI shows and which requests it sends. They are not access control: the backend `requiresAdmin` gate still decides every request.

## Sign-In Dialog (`context.useSignInDialog`)

```typescript
const openSignInDialog = context.useSignInDialog();
```

A feature that only signed-in visitors may use calls `openSignInDialog({ message })` when an anonymous visitor tries it. The dialog is the same one the header's sign-in button opens, so every plugin starts sign-in the same way instead of building a prompt that tells the visitor to find the button themselves. It closes itself once sign-in succeeds, and the session then re-renders every control that reads `useUser()`, so the caller has nothing further to do. `message` is shown above the sign-in options and should say why the dialog appeared, such as "Suggesting a relic requires an account. Sign in or create one to continue."

Wrap the returned function rather than passing it straight to `onClick`, because React would call it with the click event as its options.

## Modal (`context.useModal`)

```typescript
const { open, close, closeAll } = context.useModal();
```

`open(options)` returns a string id. Hold the id and pass it to `close(id)` — there is no implicit "close the current modal."

`open` options: `title?`, `content: ReactNode` (required), `size?: 'sm'|'md'|'lg'|'xl'`, `dismissible?`, `onClose?`. `closeAll()` clears every open modal — useful on route changes.

## Toast (`context.useToast`)

```typescript
const { push, dismiss } = context.useToast();
```

`push(toast)` returns the toast id; pass to `dismiss(id)` to remove early. Fields: `id?` (auto-generated if omitted), `tone?: 'info'|'success'|'warning'|'danger'`, `title` (required), `description?`, `duration?` (ms, default 6000, `0` disables auto-dismiss), `actionLabel?`, `onAction?`. While a mouse pointer is over a toast, that toast's countdown pauses along with the countdowns of every older toast stacked behind it and of any toast pushed during the hover. Moving through the gaps between cards keeps them paused. When the pointer leaves the toast area, each countdown resumes with the time it had left.

## Example — Page With Layout, UI, and Gating

```typescript
import type { IFrontendPluginContext } from '@/types';

export function MyPluginPage({ context }: { context: IFrontendPluginContext }) {
    const { layout, ui, useUser, useModal, useToast } = context;
    const { hasPrimaryWallet } = useUser();
    const modal = useModal();
    const toast = useToast();

    const handlePremium = () => {
        if (!hasPrimaryWallet) {
            const id = modal.open({
                title: 'Primary Wallet Required',
                size: 'sm',
                content: (
                    <p>
                        Sign with your wallet via the header WalletButton.{' '}
                        <ui.Button variant="ghost" onClick={() => modal.close(id)}>Dismiss</ui.Button>
                    </p>
                )
            });
            return;
        }
        toast.push({ tone: 'success', title: 'Premium activated' });
    };

    return (
        <layout.Page>
            <layout.PageHeader title="My Plugin" />
            <ui.Card>
                <ui.Button onClick={handlePremium}>Premium Feature</ui.Button>
            </ui.Card>
        </layout.Page>
    );
}
```

## Don't

- Import from `apps/frontend` or `src/frontend/` — cross-workspace builds fail.
- Use CSS classes for layout (`.page`, `.stack`, `.grid`) — use `context.layout`.
- Define types by importing from frontend — define inline or in plugin shared types.
- Render timestamps with `new Date().toLocaleString()` — use `ui.ClientTime`.
- Build raw `<table>` markup for admin lists — use the `Table`/`Tr`/`Td` family for visual parity with `/system/*`.

## Further Reading

- [plugins-frontend-context.md](./plugins-frontend-context.md) — index
- [plugins-frontend-context-api.md](./plugins-frontend-context-api.md) — API client
- [plugins-frontend-context-websocket.md](./plugins-frontend-context-websocket.md) — WebSocket subscriptions
- [plugins-frontend-context-styling.md](./plugins-frontend-context-styling.md) — CSS Modules and SSR
- [ui.md](../frontend/ui/ui.md) — design tokens and layout primitives reference
- [ui-ssr-hydration.md](../frontend/ui/ui-ssr-hydration.md) — `ClientTime` semantics
