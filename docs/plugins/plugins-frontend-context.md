# Plugin Frontend Context

Plugins receive `IFrontendPluginContext` as a prop on every page and component. It provides UI primitives, layout components, an HTTP client, the shared Socket.IO connection, charts, modal/toast hooks, a reactive user-identity hook, and the file picker — without crossing the `src/plugins/` ↔ `src/frontend/` workspace boundary.

## Why Dependency Injection

Direct imports from `src/frontend/` break Next.js module resolution and couple plugins to app internals — a refactor in core would cascade through every plugin. Context injection mirrors the backend `IPluginContext` pattern: plugins depend on stable interfaces, the host wires implementations.

## Shape

```typescript
interface IFrontendPluginContext {
    pluginId: string;              // namespacing for events and API routes
    layout: ILayoutComponents;     // Page, PageHeader, AdminPage, Stack, Grid, Section, SubMenu
    ui: IUIComponents;             // Card, Panel, EmbeddedContent, FigureList, Badge, Button, CopyButton, IconButton, Switch, Input, Select, Textarea, Skeleton, IconSpriteScope, SpriteIcon, StatTile, StatGrid, ClientTime, Tooltip, TronAddress, TronTransactionId, IconPickerModal, ConfirmDialog, AccountPicker, AddressSelector, Table family, Link
    charts: IChartComponents;      // LineChart, BarChart, PriceRail, Sparkline
    system: ISystemComponents;     // SchedulerMonitor, CollectionBrowser, ClickHouseTableBrowser, SystemLogsMonitor, AiToolSchemaView, ContentTranslations, TranslationStatusBadges, PageBootstrapPanel (admin)
    api: IApiClient;               // get/post/put/patch/delete with runtime base URL; beacon for events sent as the visitor leaves
    websocket: IWebSocketClient;   // socket + auto-prefixed helpers
    useUser: () => IPluginUserState;
    useSignInDialog: () => (options?: { message?: string }) => void;   // opens the site's sign-in dialog
    useModal: () => { open, close, closeAll };
    useToast: () => { push, dismiss };
    useFilePicker: () => IFilePickerClient;   // pick/upload files; provider-delivered
    useWidgetEmbedPicker: () => IWidgetEmbedPickerClient;   // Insert widget dialog for a markdown editor
    useImageGen: () => IImageGenClient;       // prompt→saved image; provider-delivered
    useTranslation: () => ITranslator;        // t(key, englishText) in the page's language
    useLocalizedHref: () => (href: string) => string;   // keeps on-site links in the page's language
    useNumberFormat: (language?: string) => INumberFormatter;   // writes figures without breaking hydration
}
```

Plugin pages destructure what they need:

```typescript
import type { IFrontendPluginContext } from '@/types';

export function MyPluginPage({ context }: { context: IFrontendPluginContext }) {
    const { layout, ui, api } = context;
    // ...
}
```

The `definePlugin({ pages: [{ path, component }] })` registration wires `context` automatically — direct exports won't receive it.

## Admin Surfaces (`context.system`)

Eight core admin components are republished to plugins so a plugin's own admin
page can offer Schedules, Database, Logs, AI Tools, and Bootstrap tabs, and
translate its managed content, without sending the operator back to `/system`. Import them from the context — never by relative path across
the workspace.

**A plugin that registers a scheduler job or owns storage must offer those
tabs, and every plugin with an admin page must offer a Logs tab.** That is a
platform rule rather than a suggestion, and it applies to every plugin with an
admin page: without them an operator diagnosing the plugin
loses the page they were on and has to pick the plugin's rows back out of the
whole deployment's inventory. The rule and its module-side equivalent are in
[frontend.md](../frontend/frontend.md#a-component-that-owns-schedules-or-storage-surfaces-them);
the `trp-onchain-typologies` workbench page is the reference implementation.

| Component | Purpose | Scoping |
|---|---|---|
| `SchedulerMonitor` | Job status, enable/disable, cron editing | `jobFilter` — names or a predicate |
| `CollectionBrowser` | MongoDB collections, documents, edit, delete | `prefix`, e.g. `plugin_<id>_` |
| `ClickHouseTableBrowser` | ClickHouse tables and rows (read-only) | `pluginId` — your `manifest.id` |
| `SystemLogsMonitor` | Log entries, level counts, live polling | `service` — `plugin:<manifest.id>` |
| `AiToolSchemaView` | One AI tool's input parameters, read-only | None — pass `schema`, the tool's `inputSchema` |
| `ContentTranslations` | The translation editor for one managed content item | `typeId` and `contentId` of the item |
| `TranslationStatusBadges` | One item's translations as a badge row for an admin list | None — pass that item's `statuses` |
| `PageBootstrapPanel` | The Bootstrap tab: default CMS pages the plugin offers, each URL's state, and a Create button | None — pass `rows` from your admin route and an `onCreate` that calls it |

`PageBootstrapPanel` is for a plugin that ships a default CMS page, such as a
page that embeds its dashboard as a widget so admins can write the text around
it on `/system/pages`. The backend half is the core `'page-bootstrap'` service
(see [plugins-service-registry.md](./plugins-service-registry.md#platform-provided-services-page-bootstrap)):
your admin routes list and create through a catalog it builds, and the panel
draws the rows those routes return. `trp-whale-alerts` is the reference.

`ContentTranslations` and `TranslationStatusBadges` are for a plugin whose
managed content type sets `translation` (see
[system-content-translations.md](../system/system-content-translations.md)). Core runs the
translation workflow, so the plugin mounts this editor rather than building
one, and shows the badge row beside each item in its list. Fetch the statuses
for the whole list in one request to
`/api/admin/content/<typeId>/translation-status?ids=<id>,<id>`, which answers
`{ statuses }` keyed by content id.

`AiToolSchemaView` is for a plugin that lists its own AI tools on its admin page.
It renders the parameter list the `/system/ai-tools` detail panel shows, so an
operator sees what a model may pass to each tool without leaving the plugin's
page. It fetches nothing; take `inputSchema` from the `IAiToolInfo` your own
admin route read from the AI tool registry.

`SystemLogsMonitor` is the required Logs tab. The plugin logger records every entry under the
service name `plugin:<manifest.id>`, so pass that. A child logger that sets its
own `service` binding records under that name instead and falls outside the
scope. In scoped mode both the entries and the level counts are filtered on the
server, the service selector is hidden, and "Clear All Logs" is removed because
it deletes every service's logs.

Both browsers filter **server-side**, so a scoped page never receives the rest
of the deployment's inventory. `CollectionBrowser` takes `allowEdit` and
`allowDelete` (default true) — turn them off where your plugin maintains
invariants across collections that a raw write would break, and point operators
at your own admin actions instead. `ClickHouseTableBrowser` has no write
counterpart by design, and accepts `hideWhenEmpty` so a plugin with no
ClickHouse tables renders nothing rather than an empty panel.

Each browser draws its own panel card: the `title` you pass, or "Collections"
and "Tables" when you pass none, followed on the same line by a summary of the
database, the shared name prefix, the number of collections or tables, and
their total size. A scoped browser lists each name without the prefix, so the
summary is the one place `plugin_<id>_` appears. Place the browsers directly on
the tab rather than inside a `Card`, which would draw a second box around the
panel. Both accept `collapsible`, which starts the browser closed behind its
title, for a page where it is one surface among several.

Both stores put a plugin's data in the same namespace, `plugin_<id>_`, with
your identifier embedded exactly as the manifest declares it. Plugin
`my-plugin` stores its documents under `plugin_my-plugin_` and its ClickHouse
tables under `plugin_my-plugin_` as well. `ClickHouseTableBrowser` takes
`pluginId` and derives that prefix itself, which is preferable to its
deprecated `prefix` prop because a hand-written string drifts when an
identifier changes, and the mistake shows up as a browser listing nothing
rather than as an error.

`CollectionBrowser` pages documents by cursor rather than by page number, which
is why it offers First and Last on any collection regardless of size. An offset
jump charges the server for every document it skips, so on a collection of tens
of millions of documents reaching the far end would stall MongoDB for a screen
of rows; each cursor page is instead a bounded range on the `_id` index and
costs the same wherever it sits. Two consequences worth knowing when you embed
it: documents are always ordered by `_id` descending, since a keyset boundary
needs a field that is unique and indexed on every collection; and the page count
comes from `estimatedDocumentCount()`, so on a collection taking live writes it
is close rather than exact. Whatever your collection keys on works — the page
cursors carry the `_id`'s BSON type along with its value, so a plugin collection
keyed on a number, a UUID, or a date pages the same as an ObjectId one.

```tsx
const { system } = context;

<system.SchedulerMonitor jobFilter={(job) => job.name.startsWith('my-plugin:')} hideStats />
<system.CollectionBrowser prefix="plugin_my-plugin_" allowDelete={false} />
<system.ClickHouseTableBrowser pluginId="my-plugin" hideWhenEmpty />
<system.SystemLogsMonitor service="plugin:my-plugin" />
<system.AiToolSchemaView schema={tool.inputSchema} />
```

## File Picker (`context.useFilePicker`)

`useFilePicker()` is the standardized way to let a user **pick a local file to upload or choose from already-uploaded files**. It returns `{ pick, isAvailable, registerProvider }`. Consumers call `pick(options)` and store the returned selection's `url`/`fileId` — both opaque, never parsed or rebuilt into an endpoint.

```typescript
const { pick, isAvailable } = context.useFilePicker();

const onChoose = async () => {
    const file = await pick({ accept: ['image/*'], title: 'Choose image' });
    if (file) setImageUrl(file.url);   // IFileSelection: { fileId, url, mimeType, name, width?, height? }
};
```

**Asking for a shape (`options.image`).** A consumer that renders an image at a
fixed ratio — a link-preview card, a header band, a button graphic — should say
so, instead of taking whatever was uploaded and correcting it on the server
afterwards. That correction is applied out of the user's sight, to a picture they
were never shown, and it routinely cuts the subject in half.

```typescript
const image = await pick({
    accept: ['image/*'],
    title: 'Choose social image',
    image: { aspectRatio: 1200 / 630, width: 1200, height: 630 }
});
```

`aspectRatio` is the shape, `width`/`height` the size the result is saved at, and
`crop` says how insistent the request is: `'optional'` (the default) offers a
crop step the user may skip, `'required'` sends every chosen image through it,
and `'off'` hides cropping entirely. A provider that can crop uses the ratio
twice — to frame its browse previews so the grid shows the part of each image
that would be used, and to lock the crop window — and returns the result as an
ordinary selection carrying `width` and `height`.

Like every other field here it is **advisory**. A provider without a crop step
ignores the block and returns the file unchanged, so keep validating what comes
back rather than assuming the shape was honored.

The picker is **core interface, provider-delivered**: core owns `useFilePicker`, but the concrete picker UI is supplied at runtime by whichever files-provider plugin is enabled (`trp-files` by default). That plugin registers its picker via `registerProvider` from its side-effect component, so **last registration wins** — an operator can disable the default provider and enable an alternative, and every consumer picks up the new UI with no code change. `registerProvider` is for provider plugins only; ordinary consumers use `pick`.

Treat files as a **capability that can be absent**: when no provider is enabled, `isAvailable` is `false` and `pick()` resolves to `null`. Hide the "choose file" control when unavailable and offer a fallback (e.g. a URL text field). `isAvailable` is reactive, so the control appears/disappears as the provider plugin is toggled.

> **Deferred: backend files-module facade.** This picker is the *frontend* half only. A core *backend* files-module facade — a stable, always-present server-side handle over the `'files'` service registry — is intentionally **not** built yet. Backend consumers still reach `IFileService` directly via `context.services.watch('files')` (already provider-agnostic). This does not limit the picker: it works and is fully provider-swappable today, because each provider ships both its picker UI and its own endpoints.
>
> **Agents/maintainers: periodically ask the project owner whether it's time to build the backend facade.** What it would add — a single core chokepoint for policy/quota/audit across all backend file writes, and a non-null handle so backend code stops hand-handling "provider not registered." What deferring costs — nothing for the picker; backend consumers keep using `watch('files')`. Surface this every so often (e.g. when adding a new backend file consumer) rather than letting the deferral quietly become permanent.

## Embedded Widgets in Markdown (`ui.EmbeddedContent`, `useWidgetEmbedPicker`)

An author can embed a widget in rendered markdown with a ` ```widget ` block, which core's markdown renderer stores as a placeholder. A plugin that shows such a body renders it with `ui.EmbeddedContent` instead of `dangerouslySetInnerHTML`, passing the stored HTML and the `embeds` its backend route got from the `'widgets'` service's `resolveEmbeds` for this request. Each placeholder renders as its widget in the server HTML. `className` is the body's typography class, and it is applied to the prose only, so the body's `p` and `a` rules never restyle a widget. On a translated page it also points each on-site link in the body, whether root-relative or an absolute URL on this site, at its version in the page's language where one is published, so pass the stored HTML unchanged. See the [Localization README](../../src/backend/modules/localization/README.md#translating-text-in-code).

```tsx
<ui.EmbeddedContent className={styles.body} html={post.renderedHtml} embeds={data.embeds} route={`/blog/${post.slug}`} />
```

A plugin's markdown editor offers the same Insert widget dialog the CMS page editor has: `const { pick } = context.useWidgetEmbedPicker()`, then `await pick()` resolves with the block to insert at the cursor, or `null` on cancel. The dialog lists types from an admin endpoint, so use it on admin pages only. `trp-blog` is the reference for both. See [Embedded widgets](../../src/backend/modules/widgets/README.md#embedded-widgets) for the contract.

## Image Generation (`context.useImageGen`)

`useImageGen()` is the "type a prompt, get a saved image back" seam — the exact same shape as the file picker, one capability over. It returns `{ generate, isAvailable, registerProvider }`. `generate({ prompt })` resolves an `IFileSelection` (`fileId`, `url`, `mimeType`, `name`) identical to what `pick()` yields, so a generated image drops into any slot a picked file fills.

```typescript
const { generate, isAvailable } = context.useImageGen();

const onGenerate = async () => {
    const image = await generate({ prompt: 'a neon TRON dashboard, dark theme' });
    if (image) setImageUrl(image.url);   // IFileSelection, already persisted
};
```

Like the picker, this is **core interface, provider-delivered**: core owns `useImageGen`, the enabled image-generation provider plugin registers the concrete generator via `registerProvider` (last registration wins), and `isAvailable` is reactive so a consumer hides its "generate" control when no provider is enabled. `generate` resolves `null` when no provider is registered and rejects when a registered provider fails — surface that reason to the user. The generator persists the image the moment it is produced, so the returned selection is immediately usable; discarding it is a consumer-side UI choice, not an un-save.

**Reference images (edit and compose).** Pass an optional `referenceImages` array — the same `IFileSelection` objects the picker or a prior generation yields — to work from existing images. How many you pass selects the operation, because "revise this picture" and "build a new picture out of these" are different requests: none generates from the prompt alone, **one** edits that image (the prompt describes the *change*), and **two or more** compose a new image the prompt refers to positionally.

Order is meaningful and preserved, so "the jacket from the second image" lines up with what the provider receives — pass them in the order the prompt names them, and show the user which is which. Providers read only each selection's opaque `fileId`, so every reference must already live in the platform inventory (the picker's upload and browse both satisfy this); no external URL is fetched. Providers cap how many references they accept and **reject** an over-limit call, as does one whose generator cannot edit or compose at all — so keep the reference control optional, surface that rejection, and never gate the prompt-only path on it. Every element must be a real selection: if your control holds fixed slots that can be empty, drop the empty ones before calling — core's runtime filter is a safety net for untyped callers, not part of the contract. The singular `referenceImage` still works but is **deprecated**: core normalizes it into the array before any provider sees it (a non-empty `referenceImages` wins when both are set), so **write new providers to read the plural field only**. Core also mirrors a lone reference back onto the singular field, so a provider pinned to a types release predating `referenceImages` keeps serving the edit path instead of silently ignoring the reference.

Composition is **opt-in**: a provider declares `supportsComposition: true` at registration to say it reads `referenceImages`, and core rejects any two-or-more-reference call to a provider that has not. Omitting the flag means no, which is what makes the gate safe by default — a provider predating the array reads only the singular field, which core clears at two or more references, so without the gate a compose request would reach it as a bare prompt and persist an unrelated image instead of failing. The flag is a capability, not a limit: a composing provider still enforces its own numeric ceiling and rejects over-limit calls with a message naming it, because that cap is model-dependent and cannot be stated once at registration.

```typescript
// Two entries → compose; pass a single entry instead to edit that one image
const composed = await generate({ prompt: 'the watch from image 1 on the wrist in image 2', referenceImages: [watch, model] });
```

Providers are provider-neutral by construction — never bind to one vendor's service name. To check whether *any* image provider is reachable, use `isAvailable`, not a probe of a specific plugin.

## Translation (`context.useTranslation`)

`useTranslation()` returns `{ t, language, direction }` for the language of the page being rendered. Write the English at the call site and give it a stable key: `t('page.title', 'Energy Markets')`. Keys are scoped to your plugin id automatically. On an English page `t` returns the English unchanged; on a translated page (`/zh/...`) it returns the stored translation, or the English when none exists yet. The same lookup runs on the server and in the browser, so it is safe in SSR-rendered components. Pass values as `{name}` placeholders through the third argument rather than concatenating, so a translator can move them.

Keys are discovered automatically the first time the server renders them and appear on `/system/localization`, where translations are stored and routes published. Keep a key unchanged when only the English wording changes: the translation is then flagged stale instead of being orphaned. See the [Localization README](../../src/backend/modules/localization/README.md).

```typescript
const { t } = context.useTranslation();
return <layout.PageHeader title={t('page.title', 'Energy Markets')} subtitle={t('page.count', '{count} markets', { count })} />;
```

A helper that builds visitor text outside a component, such as a function assembling FAQ entries, cannot call the hook. Give it a `t: ITranslator['t']` parameter and pass the component's `t` in. A page's `serverDataFetcher` and `serverMetadataFetcher` receive the same translator on `ctx.translator`; see [plugins-seo-and-ssr.md](./plugins-seo-and-ssr.md#translating-metadata) for translating a page's title, description, and structured data.

**Links.** `useLocalizedHref()` returns a function that points an on-site link at the page's language. On `/zh/resource-markets`, a plain `href="/"` would send the visitor back to the English site. Render `href={localize('/')}` instead: the prefix is added only when the target route is published in that language, and English pages and off-site links pass through unchanged, so call it on every on-site link.

Render a link to another page of the site with `ui.Link` rather than a plain `<a>`. A plain anchor reloads the whole site on every click; `ui.Link` navigates without the reload where it is safe to, and falls back to a plain anchor for a link that leaves the site or changes language, which needs a full page load. Pass it an href you have already localized, since it does not add the prefix itself. Keep plain `<a>` elements for links to files, feeds, and API routes, which are not pages. See [plugins-frontend-context-ui.md](./plugins-frontend-context-ui.md#links-uilink).

```typescript
const localize = context.useLocalizedHref();
return <context.ui.Link href={localize(`/resource-markets/${slug}`)}>{name}</context.ui.Link>;
```

**Numbers.** `useNumberFormat()` returns `{ format, language }`. Write every figure with `format(value, options)` rather than `toLocaleString()`. A call with no locale formats in the server's default during server rendering and in the visitor's browser settings afterwards, so the page fails to hydrate for anyone whose browser is not set to English. Pick a style when the default `decimal` does not fit: `integer`, `percent` (pass a fraction), `compact` ("1.2M"), or `id` for block heights, timestamps, and other values a reader may copy, which are written as plain digits in every language. Write a currency symbol around the result yourself.

With no argument the formatter follows the page's language, so a Vietnamese reader sees "1.234,5". Pass `'en'` to keep figures in English on a page where other figures are not yet formatted through the hook, because a page that mixes the two styles is harder to read. A helper outside a component takes the `format` function as a parameter, the same way it takes `t`. See the [Localization README](../../src/backend/modules/localization/README.md#translating-text-in-code).

```typescript
const { format } = context.useNumberFormat();
return <span>{format(energy, { style: 'integer' })} energy · block {format(blockNumber, { style: 'id' })}</span>;
```

## Detail Documents

| Document | Covers |
|----------|--------|
| [plugins-frontend-context-ui.md](./plugins-frontend-context-ui.md) | Layout primitives, UI components, charts, `useUser` identity gating, `useModal` |
| [plugins-frontend-context-api.md](./plugins-frontend-context-api.md) | `context.api` HTTP client, plugin-scoped paths, admin gating, runtime base URL |
| [plugins-frontend-context-websocket.md](./plugins-frontend-context-websocket.md) | `context.websocket` helpers, auto-prefixed events and rooms, reliable subscription pattern |
| [plugins-frontend-context-styling.md](./plugins-frontend-context-styling.md) | CSS Modules colocation, design tokens, SSR + Live Updates, generated registries |

## Don't

- Import from `apps/frontend` or `src/frontend/` — cross-workspace builds fail.
- Read `process.env.*` or `NEXT_PUBLIC_*` — breaks the universal Docker image.
- Add plugin styles to `globals.scss` — colocate as `.module.scss` with the component.
- Use viewport `@media` queries inside plugins — use `@container`.
- Manage your own Socket.IO connection or API client — use the injected ones.

## Further Reading

- [plugins.md](./plugins.md) — plugin system overview
- [plugins-seo-and-ssr.md](./plugins-seo-and-ssr.md) — `serverDataFetcher` for SSR initial data
- [plugins-page-registration.md](./plugins-page-registration.md) — how pages are registered and routed
- [plugins-websocket-subscriptions.md](./plugins-websocket-subscriptions.md) — backend room registration and validation
- [ui.md](../frontend/ui/ui.md) — design tokens, layout primitives, accessibility
