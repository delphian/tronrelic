# Pages Module

The pages module provides custom content management capabilities, allowing administrators to create user-facing pages (articles, documentation, announcements) with markdown authoring and dynamic routing. Pages are rendered from markdown to HTML, cached for performance, and discoverable at URLs matching their configured slugs.

Pages are **managed content** (`core:page`). Every create, read, update, delete, and restore goes through the core content service first, which runs the `content.before*` veto hooks, records who acted, holds a non-curator's change to a reviewed field in `/system/curation`, and serves visitors the last approved version while that change waits. Deletion is soft. See [system-content.md](../../../../docs/system/system-content.md) for the model.

A page can also have **translations**, one per language. Translations are a core capability every managed content type shares: the core content service keeps their state and runs the editor, the AI Suggest request, and the list of translated URLs, and this module stores the translated text and renders translated pages. A page is served in another language only while it has a published translation into it; see [Translations](#translations).

The module also owns the **page structure**: a list of roots, such as Articles and Tools, with pages placed under them by content id. It decides each page's breadcrumb trail and the cards on a root's landing page, so neither depends on the page's URL; see [Page Structure](#page-structure).

File handling is no longer part of this module. The platform-wide file inventory and upload policy live in the `trp-files` plugin ([README](../../../plugins/trp-files/README.md)) and are published on the service registry as `'files'`.

## Why This Matters

TronRelic's plugin system excels at blockchain-specific features, but administrators need simpler content pages for documentation, announcements, or marketing content. Without the pages module:

- **Content scattered across codebases** — Static pages require code changes, pull requests, and deployments for every update.
- **No admin control** — Content creators depend on developers for every text change.
- **Rigid routing** — Adding new pages requires modifying Next.js routing configuration.
- **Performance overhead** — Rendering markdown on every request wastes CPU cycles and slows page loads.
- **SEO limitations** — No structured metadata management for search engines and social sharing.

The pages module solves these by providing:

- **Database-backed storage** — Pages and settings persist in MongoDB without code deployments.
- **Frontmatter metadata** — SEO fields (title, description, keywords, Open Graph images) extracted from YAML blocks.
- **Redis-cached HTML** — Rendered markdown caches for 24 hours, reducing CPU load by avoiding repeated parsing.
- **Route conflict prevention** — Blacklist patterns prevent pages from overriding `/api` or `/system` routes.
- **Dynamic slug routing** — Pages appear at configured URLs without frontend configuration changes.
- **Automatic redirect preservation** — Old URLs redirect to current locations when slugs change, preserving SEO value.

## Architecture Overview

```
modules/pages/
├── api/
│   ├── pages.controller.ts   # Page CRUD, preview, settings, public render
│   ├── page-translations.controller.ts # Translated public reads (?language=)
│   ├── page-structure.controller.ts # Structure tab routes and the public landing page read
│   ├── pages.routes.ts       # Admin router factory
│   └── pages.public-routes.ts # Public router factory
├── database/
│   ├── IPageDocument.ts      # Page model with frontmatter fields
│   ├── IPageSettingsDocument.ts # Page-only settings (route blacklist)
│   ├── IPageStructureRootDocument.ts # One root of the page structure and its ordered page ids
│   ├── PAGE_STRUCTURE_ROOTS_COLLECTION.ts # Name of the page structure collection
│   ├── PAGE_TRANSLATION_VALUES_COLLECTION.ts # Name of the translated-text collection
│   └── index.ts
├── migrations/
│   ├── 003_add_old_slugs_to_pages.ts
│   ├── 005_strip_file_fields_from_page_settings.ts
│   ├── 007_adopt_pages_as_managed_content.ts
│   ├── 010_move_page_translations_to_core.ts
│   ├── 011_remove_legacy_page_translations.ts
│   └── 012_seed_page_structure.ts
├── services/
│   ├── page.service.ts       # IPageService singleton; routes page CRUD, public reads, and proposed edits through core
│   ├── page-structure.service.ts # IPageStructureService singleton; roots, placements, trails, landing pages
│   ├── page-trails.ts        # Reads a page's trail, and places a newly proposed page, without ever failing the caller
│   ├── PageStructureError.ts # Refusal of a page structure change, shown to the admin
│   ├── PageInputError.ts     # Refusal of a page write's input (field, title, or slug rules), shown to the caller
│   ├── page-content-type.ts  # core:page storage callbacks (IManagedContentType)
│   ├── page-translatable.ts  # core:page translation side (ITranslatableContentType)
│   ├── page-translation.service.ts # IPageTranslationService singleton; renders served translations
│   ├── markdown.service.ts   # Frontmatter parsing, render caching; HTML comes from the markdown module
│   ├── page-embeds.ts        # Fetches embedded widget data for the public renders, through 'widgets'
│   ├── page-embed-requirements.ts # Withholds a page whose required embedded widget is unregistered
│   └── page-bootstrap.service.ts  # IPageBootstrapService singleton, published as 'page-bootstrap'
├── __tests__/
├── ai-tools.ts               # AI tools: pages-list, pages-search, pages-get, and the review-held pages-propose-edit and pages-propose-page
├── PagesModule.ts            # IModule implementation
├── index.ts
└── README.md
```

**Two-phase lifecycle.** `init()` configures `PageService`, `PageTranslationService`, `PageBootstrapService`, and `PageStructureService` with the injected `IContentService`, the shared markdown renderer, and one `PageEmbedRequirements` gate shared by both page services, creates the translation values index and the page structure indexes, and builds the controllers. `PageService` needs the page structure to place a proposed page, and the structure reads pages through `PageService`, so `init()` builds one `PageTrails` wrapper first, hands it to `PageService`, and the wrapper looks the structure up on each call. `run()` registers `core:page`, which carries its translation side, on the core content service, registers the `/system/pages` menu item under the System container and the page's tab row in the `pages` menu namespace, mounts the admin router at `/api/admin/pages` and the public router at `/api/pages`, declares the page structure's landing pages to the sitemap through the `http.sitemapEntries` hook, publishes `'page-bootstrap'`, and watches the service registry for `'ai-tools'` so the page AI tools register whenever that registry is available. The module receives `hookRegistry` (`IHookRegistry`) for the sitemap declaration.

| Published service | Contract | Who uses it |
|---|---|---|
| `'page-bootstrap'` (`PAGE_BOOTSTRAP_SERVICE`) | `IPageBootstrapService` in `@/types` | The tools module (passed in at init) and any plugin that ships a default CMS page. See [Page Bootstrap](#page-bootstrap) |

`IPageService` itself is not on the registry. It can write as a curator, which publishes without review, and it edits the route blacklist, so it is passed only to core code that needs it.

## Managed Content Contract

| Surface | Value |
|---|---|
| Content type id | `core:page` (`PAGE_CONTENT_TYPE_ID`) |
| Classification ceiling | `{ egress: 'user', audience: 'public' }` — public on this platform, never offered to an external sink |
| Reviewed fields | `content`, `title`, `description`, `keywords`, `slug`, `ogImage`, `published` |
| Labels in the curation comparison | `content` reads "Markdown source", `slug` "Slug", `published` "Published"; the rest take the translation side's labels ("Social image" for `ogImage`). `content` is the whole file, so a frontmatter change shows there as well as on its own field |
| Page identifier | `contentId`, the core-issued UUID; admin routes take it as `:id`. The MongoDB `_id` is internal |
| Who is approved on save | A signed-in admin (`req.adminVia === 'user'`). A write with the `ADMIN_API_TOKEN` service token is recorded as `system:service-token` and held for review |
| Two versions | Top-level document fields hold the latest edit; the `approved` snapshot holds what visitors see |
| Public visibility | Core serves a version (see [system-content.md](../../../../docs/system/system-content.md#the-author-keeps-two-versions)); pages additionally requires that version's `published` flag |
| Soft delete | `deletedAt` on the document and the core row. Slugs and `oldSlugs` of a deleted page stay reserved, since there is no purge |
| Not yet adopted | A page without `contentId` (before migration 007 runs) is served by its own `published` flag and cannot be changed |

## Admin Page

`/system/pages` has five tabs: **Pages** (the page counts, then the list paged on the server 25 at a time with its search and status filter, and the editor it opens), **Structure** (the roots pages are placed under; see [Page Structure](#page-structure)), **Settings** (the route blacklist), **Database**, and **Logs**. The tab row is the menu module's Submenu Pattern: `run()` registers one memory-only node per tab in the `pages` namespace (`PAGES_ADMIN_SUBMENU_NAMESPACE`), each with `requiresAdmin: true` because the namespace sits outside the System container, and `PagesAdminClient.tsx` renders them with `MenuNavClient`. The `?tab=` query parameter deep-links a tab.

The Database tab shows two read-only collection browsers, because the storage has two naming schemes: the `page` prefix reaches `pages` and `page_settings`, which predate the `module_<id>_` convention, and `module_pages_` reaches the translated text and the page structure. Editing is off because a change made there would skip the core content service, or for the page structure the checks the Structure tab applies. The Logs tab shows entries under `tronrelic:pages`. The module registers no scheduler jobs, so there is no Schedules tab.

**Embedding widgets.** The editor's **Insert widget** button opens a picker listing every embeddable widget type, with the type's settings form and a **Required** switch, and writes a ` ```widget ` block at the cursor. The preview shows each embed as a labelled outline rather than the live widget. See [Embedded widgets](../widgets/README.md#embedded-widgets) and [Required Embeds](#required-embeds).

**No file dependencies.** Page editors that need attachments use `/system/files` to upload files, then paste the resulting URL into markdown. Pages does not own any file storage.

## Core Components

### PageService (`IPageService`)

Singleton implementing `IPageService`. Owns the `pages` and `page_settings` collections. Page writes and public reads go through the core content service; the service itself handles slug lookups, admin listing, rendering, caching, and the route blacklist.

**Key responsibilities:**

- Page create, update, soft delete, and restore through `IContentService`, carrying the actor
- Public reads (`getPublicPageBySlug`, `findPublicPageByOldSlug`, `renderPublicPageBySlug`, `listSitemapPages`, `listPublicPages`, `getPublicPages`) resolved through `readPublic`, so a page with only a pending edit or a deleted page never reaches a visitor, the sitemap, or an AI tool
- `listPublicPages` and `getPublicPages` return `IPublicPage` from `@/types`: the served version reduced to id, slug, title, description, keywords, Open Graph image, and the markdown body with its frontmatter, HTML comments, and scripts removed. The listing loads every visible page and filters in memory, because only core knows which of a page's two stored versions a visitor is served, so a database search could match text no visitor sees
- `proposeEdit` and `proposePage`, for automated callers: apply a field-level edit, or create a new page, as a non-curator so core always holds it for review; see [`pages-propose-edit`](#pages-propose-edit) and [`pages-propose-page`](#pages-propose-page). A proposal that sets `rootUrl` is also placed under that root of the page structure; see [Placing a new page](#placing-a-new-page)
- Admin listing decorated with review state; filtering by review state asks core for the ids first
- `findPageHoldingSlug(slug)` → `IPageSlugHolder | null`: the page holding a URL in any review or deletion state, as its slug or in its redirect history, matching what the create-time slug check refuses on. `PageBootstrapService` uses it to say whether a page can be created, and why not
- Every public read applies the [required-embed rule](#required-embeds): a page whose required embedded widget is unregistered is treated as missing
- `PageInputError` is exported from the module's `index.ts`, so another module calling `proposePage` can tell an input or slug refusal apart from a failure
- Settings management (route blacklist only)
- Markdown rendering with Redis cache, including a public-render fast path that hits cache before the database

### Required Embeds

A page built around one widget, such as the whale-alerts dashboard page, makes no sense while that widget is missing. An author marks such an embed `"required": true` in its ` ```widget ` block, or switches **Required** on in the Insert widget dialog. `parseWidgetEmbed` keeps the flag only when it is exactly `true`, and the markdown renderer stores it in the placeholder.

`PageEmbedRequirements` (`services/page-embed-requirements.ts`) reads the required types from a page's rendered HTML with `listRequiredWidgetTypes` from `@/types`, and asks the `'widgets'` service `hasType` for each. While any is unregistered, which is usually because its plugin is disabled, the page is withheld:

| Read | Effect |
|---|---|
| `getPublicPageBySlug`, `findPublicPageByOldSlug` (and so `GET /api/pages/:slug` and every translated read) | null, so the URL answers 404 and the site's catch-all route falls through to whatever else owns it |
| `renderPublicPageBySlug` | null, including when the render is already cached; the cached HTML is checked before it is returned |
| `renderPublicTranslation` | A cached translated render is checked against its own translated body; an uncached one resolves the English page, which is checked |
| `listSitemapPages`, `listPublicPages`, `getPublicPages` | The page is left out |

Nothing is stored, so the page comes back as soon as the plugin is enabled again; the frontend's 60-second fetch cache bounds how long a visitor may still see the old answer. If the widgets service itself is missing, a page with a required embed is withheld, because the embed would render as nothing, which is what the flag exists to prevent. A page with no required embed is never affected. A translation whose body leaves out a block the English body requires is still served from its cache until the cache expires, so copy the block into translations unchanged.

### Structured Data

`CmsPageArticle` (`src/frontend/modules/pages/components/CmsPageArticle/`) writes two JSON-LD blocks into every served page, in English and in each translation.

| Block | When | Built by |
|---|---|---|
| `WebApplication` | The body has a required embed (`listRequiredWidgetTypes(render.html)` is non-empty), so the page is that widget's tool page. Carries `dateModified` but no `datePublished`, and no `offers` | `buildWebApplicationStructuredData` in `src/frontend/lib/` |
| `Article` | Every other page | `buildArticleStructuredData` in `src/frontend/lib/seo.ts` |
| `BreadcrumbList` | The trail has at least two steps | `buildBreadcrumbStructuredData` in `src/frontend/lib/` |

The trail comes from the [page structure](#page-structure), not from the page's URL. The public metadata endpoint sends the steps between the home page and the page as `trail`, and `resolvePageBreadcrumbs` (`src/frontend/modules/pages/lib/`) puts Home in front and the page behind, which each route serving a CMS page calls and passes in as the `breadcrumbs` prop, so the component stays synchronous and renders in the component workbench. A page placed under no root gets Home and itself. Names go through `t()`: Home under `breadcrumbs.home`, a root under the `menuTranslationKey` the menu uses for the root's URL, so one translation covers the menu link, the landing page heading, and the breadcrumb step. Links pass through `localizeHref`, so a root not published in the page's language links its English URL.

`CmsPageArticle` also draws the same trail above the page with the core `Breadcrumbs` component, whenever it writes the `BreadcrumbList` block, so visitors see the trail search engines are told about. Each step is an `IPageBreadcrumb`: `name`, the absolute `url` the structured data needs, and the root-relative `href` the visible link uses.

### Page Heading

Every served page goes out with exactly one `<h1>`, in English and in each translation. A page without one gives a search engine no on-page statement of its topic and gives a screen reader user no page heading to jump to. An author can write the heading as the first line of the body (`# Title`). When the rendered body has no `<h1>`, `CmsPageArticle` draws the page's title as one above the body.

`resolvePageHeading` (`src/frontend/modules/pages/lib/`) makes the decision from the render response alone: its `html` and its `metadata.title`, which on a translated page is the translation's title.

| Rule | Detail |
|---|---|
| The body's heading wins | A body with an `<h1>` anywhere in it gets no second one, so a tool page can keep a short heading such as "TRON Energy Calculator" under a longer search title |
| Same style either way | The generated heading sits in a `<header>` carrying the body's typography class, so the rule that styles an author's `<h1>` styles it too |
| Widgets do not count | An embedded widget's own headings start at `<h2>`, so a widget neither supplies the page heading nor duplicates it. Keep a new widget's headings at `<h2>` or below |
| Do not repeat the title as `##` | A body that opens with an `<h2>` repeating the title shows the title twice. Write that line as `#`, or leave it out |

### Page Structure

`PageStructureService` (`services/page-structure.service.ts`, contract `IPageStructureService` in `@/types`) is the one place that says where a CMS page sits in the site. It holds a list of roots, and under each root an ordered list of pages by content id. A root is a section one level below the home page, such as Articles or Tools. The structure never reads a page's URL, so `/p/tronlink-energy` can sit under Articles, and a page moved to another slug keeps its place.

| Rule | Detail |
|---|---|
| One place per page | A page is placed under at most one root, because it has one trail. Adding a page that sits under another root moves it. The move removes the page from the other roots as they are stored at that moment, so two saves placing the same page at once can leave it under neither root, which an admin corrects by saving again, but never under both |
| Breadcrumb trail | `getTrail(pageId)` returns the root the page is placed under as `[{ label, url }]`, or an empty list. Both public metadata endpoints send it as `trail`; see [Structured Data](#structured-data) |
| Landing page | A root with `servesLandingPage` on is served by this module at its `url`: `getLanding(url, language)` returns the root's label, description, and search title (`seoTitle`, empty when unset) and one card per page under it that visitors can reach, in the admin's order. A card's title and description are the page's own |
| Translated landing page | In a language other than English a card is kept only when its page has a published translation into it, and it carries the translated title and description. A landing page with no card is not served, so the URL falls through to whatever else answers there |
| Landing page off | A root with `servesLandingPage` off points at a URL another component serves, such as the Tools menu's `/tools`, and only supplies the breadcrumb step |
| Not content | Placement is site organization an admin sets. It is stored outside the page document and is not held for review. A proposed page can name the root it starts under; see [Placing a new page](#placing-a-new-page) |

A root's `url` must be a root-relative path of lowercase letters, digits, and hyphens, must not match the route blacklist, and must not be used by another root. Its `seoTitle` is trimmed and may hold no control characters and at most `SEARCH_TITLE_LIMITS.max` (120) characters. A root that serves its landing page also may not take a URL a page holds, because the catch-all route serves a CMS page first. A refusal is a `PageStructureError` with code `invalid` or `not-found`, whose message is written for the admin.

**Structure tab.** `/system/pages` → Structure lists every root with its pages. Pages are moved up, moved down, removed, and added from a picker of every page on the site, and each of those saves at once. The root's name, URL, description, search title, and landing page switch are a small form with its own Save. The search title becomes the landing page's `<title>`; left empty, the title is the name followed by `| TronRelic`. Each placed page shows whether it is live, not served (a draft, unpublished, or waiting for review), or deleted; the last two keep their place and are left off the landing page.

Admin routes, under `/api/admin/pages` behind `requireAdmin`. Every change answers `{ roots }`, the whole structure after it, because moving a page changes two roots at once.

| Method | Path | Body |
|---|---|---|
| GET | `/structure` | — |
| POST | `/structure/roots` | `IPageStructureRootInput`: `label`, `url`, `description?`, `seoTitle?` (empty clears it), `servesLandingPage?` (default true), `order?` |
| PATCH | `/structure/roots/:rootId` | The fields to change |
| DELETE | `/structure/roots/:rootId` | —. The pages under the root are kept and are no longer placed |
| PUT | `/structure/roots/:rootId/pages` | `{ pageIds }`, the root's pages in order |

Public: `GET /api/pages/structure/landing?url=<path>&language=<code>` answers `{ landing }` (`IPageStructureLanding`) or 404. The site's catch-all route asks it after CMS pages and plugin pages and before menu categories, so a root that serves its landing page replaces the menu's category page at the same URL. The frontend draws it with `PageStructureLanding` (`src/frontend/modules/pages/components/`), which lists the cards with the core `LinkCard` and writes `BreadcrumbList` and `ItemList` structured data. The heading and description are translated with the menu's keys for the root's URL, and the `<title>` follows the menu's [search title rule](../menu/README.md#node-semantics) with the root's `seoTitle`.

**Sitemap.** `run()` registers a `http.sitemapEntries` handler that adds one entry per landing page the module serves in English, dated by its newest card. `listLandingAddresses()` supplies them.

#### Placing a new page

A page created through `proposePage` can arrive already placed. The proposal names a root by its URL in `IPageProposal.rootUrl`, such as `/tools`, and once the page exists `PageService` adds it to the end of that root through `placeUnderRoot(rootUrl, pageId)`. The result reports the root as `placedUnder`, or null.

| Caller | Root it names |
|---|---|
| The tools module's Bootstrap tab | `/tools` for every tool page, set once for the whole list in `TOOLS_BOOTSTRAP_PAGES.ts` |
| A plugin's Bootstrap tab | Whatever `rootUrl` the plugin sets on its `IPageBootstrapItem` proposal |
| The `pages-propose-page` AI tool | The `root` input, when the model sends one |
| The admin page editor | None. An admin places the page on the Structure tab |

| Rule | Detail |
|---|---|
| Placed once | Placement happens when the page is created and never again. `placeUnderRoot` does not move a page that already sits under a root, so it cannot undo an admin's choice |
| Nothing shows before approval | The placement is stored at once, but a trail and a landing page only describe pages visitors can reach. The Structure tab lists the page under its root as "Not served" until a curator approves it |
| The curator sees it | `PageContentType.describe` adds a "Placed under" row to the queue item, such as `Articles (/articles)`, because approving the page is also what lists it on that root's landing page |
| An unknown root does not refuse the page | When no root has the URL, the root is full, or the write fails, the page is still created and is left unplaced. A component can therefore name its root without knowing whether an admin kept it. `rootUrl` itself must be text of at most 120 characters, or the proposal is refused before anything is created |
| A rejected page keeps its row | Rejecting or deleting a placed page does not remove it from the root. It is never listed to visitors, and an admin removes the row on the Structure tab |

The AI tool is stricter than the service on one point, and checks the root exists before it creates the page; see [`pages-propose-page`](#pages-propose-page).

`PageService` reaches the structure through `PageTrails` (`services/page-trails.ts`), which never throws: a failed placement is logged and reported as "not placed", because the page has been created by then. `listRootSteps()` returns each root's name and URL without loading its pages, for a caller that only needs to know which roots exist.

**What is still done by hand.** A page created in the admin editor, and a page whose proposal named no root, is placed on the Structure tab. Navigation is separate too: the structure writes nothing to the menu, so a menu entry for a page is still added on `/system/menu`.

### Page Bootstrap

`PageBootstrapService` (`services/page-bootstrap.service.ts`) lets a module or plugin offer default CMS pages that an admin creates from a Bootstrap tab, such as a tool page whose text admins then edit without a deploy. It is the only page access the registry offers.

| Member | Behaviour |
|---|---|
| `createCatalog(items, logger)` → `IPageBootstrapCatalog` | Binds the owner's `IPageBootstrapItem` list. Throws when two entries share an id. Pass the owner's logger so created pages are logged on its Logs tab |
| `catalog.list()` → `IPageBootstrapRow[]` | One row per entry, with the `PageBootstrapState` of its URL from `findPageHoldingSlug` |
| `catalog.create(id)` → `IPageBootstrapCreateResult` | Proposes the entry's page through `proposePage` when its URL is free, so it waits in `/system/curation`. A refusal is returned rather than thrown, as `{ created: false, reason, message }`, because a plugin cannot recognise core's error classes; only a failure with no known cause throws |

An entry's `proposal` is an `IPageProposal`, so the owner sets `rootUrl` on it to have the created page placed under a root of the [page structure](#placing-a-new-page), such as `/tools`. Without it the page shows Home and itself in its breadcrumb until an admin places it. A root that no longer exists does not make Create fail.

| Refusal `reason` | Cause | Status (`PAGE_BOOTSTRAP_REFUSAL_STATUS`) |
|---|---|---|
| `unknown-entry` | No entry with that id | 404 |
| `address-held` | A page holds the URL, including a deleted or rejected one, or took it between the check and the write | 409 |
| `invalid-proposal` | `PageInputError` on a field while the URL was still free | 409 |
| `vetoed` | A `content.beforeCreate` hook refused | 403 |
| `curation-unavailable` | The curation queue is not running, so nothing was created unreviewed | 503 |

The frontend half is `PageBootstrapPanel` in `src/frontend/modules/pages`, given to plugins as `context.system.PageBootstrapPanel`. The owner supplies the rows and an `onCreate` that calls its own admin route. The tools module's Bootstrap tab on `/system/tools` and the whale-alerts plugin's Bootstrap tab are the two users.

### PageContentType (`IManagedContentType`)

The storage side of `core:page`, called only by the core content service. Its `describe`, which the curation queue renders, lists the page's slug, published flag, description, keywords, and social image, plus a "Placed under" row naming the page structure root the page sits under, when it has one. Parses frontmatter, validates slugs against the blacklist and every other page (including deleted pages and approved snapshots), keeps `oldSlugs` when a slug changes, writes the latest edit, copies it into the `approved` snapshot on `approve`, and soft-deletes by setting `deletedAt`. `discardCreate` removes a page whose create core could not finish (for example, the review hold failed), which frees its slug for a retry. Every storage step drops the render caches for the slugs it touched. A public render that resolved the page just before that step can still write the old version back afterwards, because `ICacheService` has no compare-and-set, so a stale render can survive until the next change to the page or the 24-hour TTL.

### MarkdownService

Parses frontmatter using `gray-matter` and caches rendered HTML in Redis with a 24-hour TTL keyed `page:html:{slug}`. It does not convert markdown to HTML itself: `renderMarkdown` calls the shared renderer from the [markdown module](../markdown/README.md), which applies GitHub Flavored Markdown and `rehype-sanitize`, so pages follow the same sanitize rules as the blog. The module receives that renderer as its `markdownRenderer` dependency and passes it to `PageService` and `PageTranslationService`.

`stripHiddenMarkup` removes HTML comments and `<script>` elements from markdown, the two things the sanitizer hides from visitors along with their contents. Every public read that returns markdown instead of HTML passes through it, so markdown cannot reveal a note an author left in a comment. It works on the raw HTML the parser finds, which keeps a comment written inside a code block (the page shows that one), and it edits the original text rather than re-serializing, so all other formatting stays as written.

### PagesController

Admin REST API at `/api/admin/pages` (gated by `requireAdmin`):

- `GET /` — one page of pages, newest first, as `{ pages, total, stats }`, where `total` counts the pages the filters match across every page (for the pager) and `stats` holds the counts above the list. Optional `published`/`search`/`curation`/`deleted` filters and `limit` (held to 1–100, default 50) and `skip` paging; the admin page asks for 25 at a time. The service contract is `IPageService.listPages(IPageListOptions)` → `IPageListPage`
- `GET /:id` — single page by content id, latest edit
- `POST /` — create page from frontmatter+markdown
- `PATCH /:id` — update page
- `DELETE /:id` — soft-delete page (invalidates cache)
- `POST /:id/restore` — restore a soft-deleted page
- `POST /preview` — render markdown without persisting (live editor preview)
- `GET /settings` — page settings: the route blacklist
- `PATCH /settings` — update settings

Write failures from the core content service map to statuses by their `code` through `sendContentWriteError` in `src/backend/services/content-http.ts`: `not-found` 404, `deleted`/`not-deleted` 409, `vetoed` 403, `forbidden` 403, `curation-unavailable` 503, `superseded` 409, `source-changed` 409; a page validation error is 400.

Public API at `/api/pages`:

- `GET /structure/landing` — the landing page of a root of the page structure; see [Page Structure](#page-structure)
- `GET /:slug` — published page metadata: `title`, `slug`, `description`, `keywords`, `ogImage`, `createdAt`, and `updatedAt`, plus `requestedSlug`, which differs from `page.slug` when the request matched an old slug, and `trail`, the breadcrumb steps between the home page and the page from the page structure. A failure to read the structure sends an empty trail and is logged, so it never stops the page being served. Nothing else leaves the server: not the markdown source, which can hold comments the rendered page hides, and not the redirect history or review state
- `GET /:slug/render` — rendered HTML with metadata (cache-first, falls through to redirect on miss), plus `embeds`: one `IWidgetData | null` per widget the body embeds with a ` ```widget ` block, in document order. The HTML cache holds only the placeholders; `PageEmbeds` (`services/page-embeds.ts`) fetches the widget data on every request through the `'widgets'` service's `resolveEmbeds`, with the page's current slug as the route. See [Embedded widgets](../widgets/README.md#embedded-widgets)

Both public endpoints answer an unexpected failure with a 500 carrying only a generic `error` string. The caller is anonymous, so the underlying message, which can name hosts, collections, or query details, goes only to the log under the `tronrelic:pages` service.

## AI Tools

`ai-tools.ts` registers five tools on the core `'ai-tools'` registry under provider id `pages`: three reads, plus an edit tool and a new-page tool whose every change is held for review. The reads go through `listPublicPages` and `getPublicPages`, so they return only what a visitor sees: drafts, edits waiting for review, and deleted pages never reach them.

| Tool | Input | Returns |
|---|---|---|
| `pages-list` | `page` (1-based, default 1), `limit` (default 20, at most 50) | `total`, `page`, `limit`, `hasMore`, and `pages[]` of `{ id, slug, title, description, keywords, updatedAt, excerpt }`, with no body |
| `pages-search` | `query` (1–100 characters), `page`, `limit` | The same, filtered by a case-insensitive literal substring of the title, slug, description, keywords, or body |
| `pages-get` | `pages`: 1–5 entries, each a content id, a slug starting with `/`, or a full URL reduced to its path | `pages[]` of `{ requested, found, page }` in the order asked. `page` carries the markdown body without frontmatter, HTML comments, or scripts, cut to 20,000 characters with `truncated` and `totalCharacters` when cut, or is null when no published page answers. An old slug resolves to the page at its current slug |

All three declare `{ sideEffect: 'read', reversible: true, sensitivity: 'public' }`. That passes the MCP safety floor, so an admin can grant them to any user group on `/system/mcp`, and they may run in scheduled prompts. They do not declare `surfacesUntrustedContent`, because every served version was written or approved by a curator. A page not yet adopted by migration 007 has a null `id` and is read by slug.

### `pages-propose-edit`

Edits an existing page and never publishes the change itself. The handler checks the `pageId` shape and calls `IPageService.proposeEdit` (input `IPageEditProposal`, result `IPageEditProposalResult`, all in `@/types`), which builds the page's new markdown and saves it through `updatePage`, the same method the admin editor uses, as `system:ai-tool:pages-propose-edit`, a non-curator. `updatePage` is the only place a page change is sent to `IContentService.update`. Core holds the change in `/system/curation`, and visitors keep seeing the approved version until a curator approves it. An edit to a page that already has a pending edit is applied on top of it and joins the same queue item.

Capability: `{ sideEffect: 'external', reversible: false, sensitivity: 'public', forcesCuratorReview: true, curationTypeId: 'core:page' }`. Because every effect lands in the queue, the governor treats it as safe on unattended paths. It does not pass the MCP safety floor, so granting it on `/system/mcp` needs a group cleared for restricted tools.

| Input | Rule |
|---|---|
| `pageId` | Required; a content id |
| `title` | 1–200 characters. The page keeps its slug |
| `body` | Markdown without a frontmatter block, 1–20,000 characters. Replaces the whole body |
| `description` | Up to 500 characters; an empty string clears it |
| `keywords` | Up to 20 entries of 1–64 characters; replaces the list, duplicates dropped |
| `ogImage` | A path starting with `/` (not `//`) or an `https` URL, up to 1,024 characters; an empty string clears it |

Returns `{ success, pageId, slug, pendingReview }`. A refused field, an unknown or deleted page, or a vetoed change comes back as `errorKind: 'input'` with a message the model can act on.

**What it cannot change, and why.** The `slug` and `oldSlugs` are out of reach because a slug change moves the page's URL. The `published` flag is out of reach because publishing is a curator's decision. Pages store everything as one markdown string, so `proposeEdit` rebuilds the content from the page's latest version with `MarkdownService.editFrontmatter`: the changed keys are laid over the stored frontmatter, every other key is kept, and the stored slug is written back explicitly so a retitle cannot move a page whose slug was derived from its title. A body that opens with its own frontmatter block is refused, so a body edit cannot carry new metadata in with it. Rebuilding writes the frontmatter in gray-matter's YAML layout, so quoting and key order can change even where no value did.

**When a body cannot be replaced.** `pages-get` cuts bodies at 20,000 characters (`MAX_PROPOSED_BODY_CHARACTERS`, shared by both tools) and strips HTML comments and scripts. A model replacing the whole body of a page it did not see in full would delete what it missed, so `proposeEdit` refuses a body edit when the stored body is longer than that or holds a comment or script. The other fields stay editable on such a page.

### `pages-propose-page`

Drafts a new page and never publishes it itself. The handler forwards the raw fields to `IPageService.proposePage` (input `IPageProposal`, result `IPageProposalResult`, both in `@/types`), which checks them, writes the markdown with `MarkdownService.composeMarkdown`, and creates the page through `createPage` as `system:ai-tool:pages-propose-page`, a non-curator. Core holds the create in `/system/curation`. A page whose only version is held has no approved version, so nothing is served at its slug until a curator approves it.

The page is written with `published: true`, so approving it is what puts it live. A curator who wants it stored but hidden edits it on `/system/pages` instead of approving it as proposed. The tool has no `published` input for the same reason `pages-propose-edit` has none: publishing is a curator's decision, and here that decision is the approval.

Capability: the same `PAGE_EDIT_CAPABILITY` as `pages-propose-edit`, so it is safe on unattended paths, fails the MCP safety floor, and can never be granted to the anonymous MCP group.

| Input | Rule |
|---|---|
| `title` | Required; 1–200 characters |
| `slug` | Optional; normalized with `sanitizeSlug`, trailing slashes removed, at most 120 characters, no empty path segment, not `/`. Absent derives it from the title |
| `body` | Required; markdown without a frontmatter block, 1–20,000 characters |
| `description` | Required; 1–500 characters |
| `keywords` | Optional; up to 20 entries of 1–64 characters, duplicates dropped |
| `ogImage` | Optional; a path starting with `/` (not `//`) or an `https` URL, up to 1,024 characters |
| `root` | Optional; the URL of a root of the page structure, such as `/articles`, at most 120 characters. The tool's description calls a root a "section". Absent or empty places the page under none |

Returns `{ success, pageId, slug, pendingReview, placedUnder }`, where `slug` is the normalized URL and `placedUnder` is the `{ label, url }` of the root the page was placed under, or null.

**The `root` input is checked before the page is created.** The handler reads the roots with `IPageStructureService.listRootSteps()` and, when no root has the URL, returns `errorKind: 'input'` listing the URLs and names of the roots that exist, and creates nothing. `proposePage` on its own would create the page unplaced, which suits a component shipping a default page but not a model: a misspelled URL would produce a page in no section, and the model has no tool to place a page afterwards. A call without `root` does not read the structure. The description tells the model to set `root` only when the request names a section, so a drafted page is not listed on a landing page by default.

**Placement and the review claim.** The placement is written at once, outside the curation queue, and the tool still declares `forcesCuratorReview`. That holds because the placement shows nothing until a curator approves the page, and the queue item names the root; see [Placing a new page](#placing-a-new-page). Whether the slug is free, not reserved by another page's redirect history, and not blacklisted is checked by `PageContentType` during the create. Those checks, like every title and slug rule the content type applies, throw `PageInputError`, so the tool returns them as `errorKind: 'input'` and the model can pick another slug. The admin controller still answers them with 400, as it does for any refusal that is not a content service error.

Blog posts are not pages. The `trp-blog` plugin has its own `list-blog-posts`, `search-blog-posts`, and `get-blog-post` tools. Every page tool's description carries the same routing rule, `PAGES_VERSUS_BLOG_GUIDANCE` in `ai-tools.ts`: a page is standing reference content kept current at a fixed URL, and dated writing about something that happened belongs in a blog post. The blog tools carry the matching rule from their side. The rule refers to the blog tools without naming them, because the blog is a plugin that can be disabled. These tools return English pages only. Translations are read and proposed through the core content service's tools, `content-get-translation` and `content-propose-translation`, with `typeId` `core:page`; see [Translations](#translations).

## Translations

A translation holds one page's visitor-facing text in one language. It has no slug of its own: the Chinese translation of `/about` is served at `/zh/about`, which is the URL the localization module's prefix rule already gives that path. Translations are the per-page opt-in to a language. A page without a published translation into a language gets no translated URL, no `hreflang` link, no translated sitemap entry, and no entry in the language switcher.

The core content service runs the translation workflow for every translatable type — who may write, the stale fingerprint, published and deleted state, the AI Suggest request, the editor, and the translated URLs. Its contract and admin routes are documented once, in [system-content-translations.md](../../../../docs/system/system-content-translations.md). This section covers only what pages supplies.

| | |
|---|---|
| Translation side | `PageTranslatable` (`services/page-translatable.ts`), set as `PageContentType.translation` |
| Fields | `title` (text, required), `description` (multiline), `keywords` (string list), `body` (Markdown, required), `ogImage` (URL; empty means the English page's image) |
| English values | The page at the version core chose; `body` is its markdown without frontmatter |
| Public paths | The page's slug and old slugs, while its served version is `published`. An old slug containing anything but `a-z`, `0-9`, `-`, and `/` is left out |
| Translated text | `module_pages_translation_values`, through the store core hands out; unique on `(contentId, language)`, where `contentId` is the page's id |
| Admin UI | `/system/pages` → a page's **Translations** button opens the core `ContentTranslations` editor, with the page editor's preview endpoint as its Markdown preview. Each row in the page list shows the core `TranslationStatusBadges` row: one badge per live translation, green when published, amber when the English changed, neutral for a draft |
| Who may write | A signed-in admin, live at once. The `ADMIN_API_TOKEN` service token is refused with 403, because a direct save is not reviewed |
| Proposals | `PageTranslatable.proposals`, built with `createValueStoreProposals(store)`, so a non-curator such as the `content-propose-translation` AI tool can propose a page translation that waits in `/system/curation`. Pages add no value rule of their own. See [system-content-translations.md](../../../../docs/system/system-content-translations.md#proposed-translations) |
| Served when | The page is served at that slug, the translation is published and not deleted, and the language is enabled |

**No English fallback.** A translated request for a page with no published translation into that language is a 404, never the English body. The same applies when an administrator publishes a route pattern covering a CMS page on the localization Routes tab: requests in that language 404 until the page has a translation.

**Rendering.** `PageTranslationService` resolves the English page served at the slug, asks core for the published translation with `readPublicTranslation`, lays the translated values over the page, and renders the translated body. A translation's render is cached under `page:render-translation:{language}:{slug}` with the tag `page:translations:{slug}`. `MarkdownService.invalidateAllCaches(slug)` clears that tag along with the English keys, and both a page change and a translation change (through `onTranslationChanged`) call it, so any change drops every language's render at that slug. The cached HTML keeps the links the translator wrote; the site's catch-all route passes it through `localizeHtmlLinks` before drawing it, so each on-site link points at its version in the page's language where that is published. See the [Localization README](../localization/README.md#translating-text-in-code).

**Localization snapshot.** Page changes that can alter which URLs are served — an approval, a delete, a restore — call `onLocalizedRoutesChanged`, which bootstrap points at `LocalizationService.invalidate()`. Translation changes ask for the same rebuild through the core content service. The localization service also rebuilds a snapshot containing content routes after 60 seconds, which bounds the case where an approval finishes after the rebuild it asked for.

Public: `GET /api/pages/:slug?language=<code>` and `GET /api/pages/:slug/render?language=<code>` answer with the translation in the same shapes as the English endpoints (the render's `embeds` are fetched in the translation's language), following an old slug to the page's current one. Without `language`, or with `language=en`, the request reaches the English handler unchanged. The site's catch-all route adds the parameter on translated requests.

## Database Schema

### `pages`

```typescript
interface IPageDocument {
    _id: ObjectId;                 // Internal; address pages by contentId
    contentId?: string;            // Core content id; absent until migration 007 adopts the page
    deletedAt?: Date | null;       // Soft delete marker
    approved?: IPageVersionDocument | null; // What visitors see; null until approved
    title: string;                 // Latest edit from here down
    slug: string;                  // Current URL path (unique)
    oldSlugs: string[];            // Previous slugs that redirect here
    content: string;               // Full markdown including frontmatter
    description: string;
    keywords: string[];
    published: boolean;
    ogImage: string | null;
    authorId: string | null;       // Reserved for future multi-author
    createdAt: Date;
    updatedAt: Date;
}
```

`IPageVersionDocument` holds the same page fields as the latest edit plus `approvedAt`. The review state and audit fields live on the page's row in the core `content_items` collection, not here.

**Indexes:** `oldSlugs` (migration 003), `contentId` (unique where present, migration 007), `text_search`, the text index on `title`/`slug`/`description` that the admin list's `search` filter needs (migration 008), and `slug_1`, unique across every page including soft-deleted ones (migration 009). Every index here is created by a migration; the module creates none at boot. The Mongoose schema this collection had before the move to the native driver (commit 4e4c9d9a) also declared `published` and `{ published: 1, createdAt: -1 }`; those only sped up queries on a collection of a few dozen pages and were not restored.

`PageContentType.assertSlugsAvailable` remains the main slug guard, because it also checks approved snapshots and redirect history, which a single index cannot. The unique index catches the one case the check cannot: two saves of the same slug arriving together. `toSlugConflictError` turns that refusal into the check's own message, "A page with slug … already exists".

**Validation rules:** slug must start with `/`, must not match a blacklist pattern, must not collide with another page's `slug` or `oldSlugs`, must not appear in its own `oldSlugs` (no circular redirects). Title is required.

### `module_pages_translation_values`

```typescript
interface ITranslationValueDocument {   // From src/backend/services/content-translation-store.ts
    _id: ObjectId;
    contentId: string;                  // Core content id of the page
    language: string;                   // Language code, never 'en'
    values?: {                          // Absent while only a proposal exists
        title: string;
        description: string;
        keywords: string[];
        body: string;                   // Markdown without frontmatter
        ogImage: string;                // Empty: the English page's image
    };
    updatedAt?: Date;
    proposedValues?: { /* same shape */ };  // A proposed translation waiting for review
    proposedAt?: Date;
}
```

**Indexes:** `(contentId, language)` (unique), created at boot by `PageService.ensureTranslationIndexes`. Whether a translation is published or deleted, its fingerprint, and its audit fields live in the core `content_translations` collection, not here.

`module_pages_translations`, where translations were stored as `core:page-translation` managed content, is no longer read. Migration 010 copied it into the collection above and left it in place for rollback; migration 011 removes it once an operator chooses to.

### `module_pages_structure_roots`

```typescript
interface IPageStructureRootDocument {
    _id: ObjectId;
    rootId: string;              // UUID the module issues; the id the API uses
    label: string;               // Breadcrumb step and landing page heading
    url: string;                 // URL the step links to, such as /articles
    description: string;         // Landing page text; empty when unset
    seoTitle?: string;           // Landing page <title>; absent on roots saved before it existed, read as empty
    servesLandingPage: boolean;  // False: another component serves `url`
    order: number;               // Sort position among roots
    pageIds: string[];           // Content ids of the placed pages, in landing-page order
    createdAt: Date;
    updatedAt: Date;
}
```

**Indexes:** `rootId` (unique) and `url` (unique), created at boot by `PageStructureService.ensureIndexes`. That a page id appears under one root only is enforced by the service, which reads every root on each call; the collection holds a handful of documents.

### `page_settings`

```typescript
interface IPageSettingsDocument {
    _id: ObjectId;
    blacklistedRoutes: string[];  // Regex patterns
    updatedAt: Date;
}
```

The AI translation settings that briefly lived here moved to the core `content_translation_settings` collection in migration 010.

File-related fields (`maxFileSize`, `allowedFileExtensions`, `filenameSanitizationPattern`, `storageProvider`) were removed by migration `module:pages:005_strip_file_fields_from_page_settings` after `module:files:001_files_settings` copied them into the Files module's settings collection.

## Automatic Redirect System

When a page slug changes, the previous slug is appended to `oldSlugs` automatically. Visitors hitting an old slug receive page data carrying both `requestedSlug` and the current `page.slug`; the frontend catch-all route compares the two and triggers a `redirect()`. The `oldSlugs` index makes the lookup sub-millisecond at thousands-of-pages scale, and the redirect check only runs on slug misses, so normal page loads pay zero overhead.

Conflict prevention is comprehensive: a new slug cannot collide with another page's current slug or with any page's `oldSlugs`; an `oldSlugs` entry cannot collide with another page's current slug or `oldSlugs`; a slug cannot appear in its own `oldSlugs` (preventing redirect loops). Each check covers both versions of every other page, the latest edit and the `approved` snapshot, because visitors are served the approved version while an edit waits for review.

A rename held for review adds the live slug to `oldSlugs` before anyone approves it. If a curator rejects the rename, the page is still live at that slug. So when an edit without an `oldSlugs` frontmatter field moves the page back to the slug of its approved version, that slug is dropped from the inherited history instead of being refused.

## Migration History

- `module:pages:003_add_old_slugs_to_pages` — added the `oldSlugs` array and its index to the `pages` collection.
- `module:pages:004_files_inventory` — historical, created `module_pages_files` from the legacy `page_files`. The `trp-files` plugin has since moved it to `plugin_files_files`.
- `module:pages:005_strip_file_fields_from_page_settings` — removed file-policy fields from `page_settings` after `module:files:001_files_settings` copied them into the new collection.
- `module:pages:006_add_blog_route_to_blacklist` — added `^/blog(/.*)?$` to the route blacklist in existing `page_settings`, so a CMS page cannot shadow the `trp-blog` plugin's routes.
- `module:pages:007_adopt_pages_as_managed_content` — adopted every existing page as `core:page`: assigned a `contentId`, snapshotted published pages as their approved version, and wrote a core `content_items` row per page (published pages recorded as `approved`, unpublished pages with no review state). Safe to re-run.
- `module:pages:008_restore_pages_text_index` — restored the `text_search` text index the Mongoose schema used to build, without which the `/system/pages` search fails with "text index required for $text query". One `createIndex` call after read-only checks; a no-op when the same index exists, and refuses, without writing, when a different text index exists.
- `module:pages:009_restore_pages_slug_unique_index` — restored the unique `slug_1` index the Mongoose schema used to build, so two pages can never be stored under one URL. One `createIndex` call after read-only checks; a no-op when the unique index exists, and refuses, without writing, when pages already share a slug (listing them) or when a non-unique `slug_1` exists.
- `module:pages:010_move_page_translations_to_core` — moved page translations from the retired `core:page-translation` type to the core content translation service: copied each translation's served text into `module_pages_translation_values`, wrote its state row in `content_translations` (keeping its fingerprint, so stale flags carry over), closed any review item still pending for the old type as rejected, and moved the AI translation settings from `page_settings` to `content_translation_settings`. A translation that only ever existed as a held or rejected edit is moved unpublished. Until it runs, pages are served in English only. Safe to re-run.
- `module:pages:011_remove_legacy_page_translations` — removes what migration 010 kept for rollback: the `core:page-translation` rows in `content_items` and the `module_pages_translations` collection. Not part of any deploy; run it from `/system/database` once the site has run on the new translations long enough that a rollback will not be needed. It first checks that every old translation has its state row and its text in the new collections, and refuses without deleting anything when one does not. There is no rollback short of a backup. On a replica set the drop is refused inside the migration's transaction, so the emptied collection stays and can be dropped by hand.
- `module:pages:012_seed_page_structure` — seeds the [page structure](#page-structure) with the sections the site had when trails came from URLs: a Tools root at `/tools`, serving no landing page, holding every page whose URL starts with `/tools/` and created even when there is no such page yet, so a tool page created from the Bootstrap tab afterwards is placed under it; and an Articles root at `/articles`, serving its landing page, holding the pages the entries under the Articles menu container link to, in menu order, matched by current URL or redirect history. Until it runs, every page's trail is Home and itself. Once it runs, `/articles` is served by this module with a card per page instead of the menu's category page; the menu entries are left as they are. A root whose URL exists and a page already placed are left alone, so it is safe to re-run.

## Related Documents

- [Managed Content](../../../../docs/system/system-content.md) — the core content service pages are managed by
- [trp-files README](../../../plugins/trp-files/README.md) — Where the file inventory and upload policy live
- [Backend Modules Overview](../../../../docs/system/modules/modules.md)
- [Module Architecture](../../../../docs/system/modules/modules-architecture.md)
- [Database Access](../../../../docs/system/system-database.md)
