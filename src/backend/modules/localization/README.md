# Localization Module

Serves the site in languages other than English. Administrators add languages, publish routes in them one at a time, and store translations ahead of time; the frontend serves each translated page at its own `/<code>/...` address from memory, with no translation happening while a visitor waits. With no language enabled the module changes nothing: every URL stays English and every page renders exactly as before.

## Quick Reference

| | |
|---|---|
| Module id | `localization` |
| Service registry name | `'localization'` → `ILocalizationService` (read-only: snapshot, catalog, `translate`, `getLanguage`, `getLanguagesForPath`) |
| Admin UI | `/system/localization` — Languages, Routes, Translations, Content, Switches, Settings, Database, Logs tabs |
| Public API | `/api/localization` |
| Admin API | `/api/admin/system/localization` (`requireAdmin`, grouped rate limiter) |
| Types | `@/types` → `packages/types/src/localization/` (contracts plus the shared helpers `matchRoutePattern`, `isValidRoutePattern`, `resolveLocalizedPath`, `findPublishedLanguages`, `localizePath`, `localizeHref`, `localizeSiteHref`, `localizeHtmlLinks`, `isOnSitePath`, `canNavigateInPage`, `interpolateTranslation`, `formatNumber`, `describeUnsupportedFlag`, `DEFAULT_LANGUAGE`) |
| Frontend hooks | `useTranslation`, `useLocalization`, `useLocalizedHref`, `useNumberFormat` |
| Storage | `module_localization_languages`, `module_localization_routes`, `module_localization_keys`, `module_localization_translations`, `module_localization_settings`, `module_localization_switch_daily` |
| AI provider | Read per request from the core `'ai-providers'` registry (`IAiProviderRegistry`); the module works without one, and only the Suggest buttons need it |
| AI tools | `localization-get-status` (read / internal / untrusted) on the core `'ai-tools'` registry, provider id `localization` — see [AI Tool](#ai-tool) |
| Frontend module | `src/frontend/modules/localization/` — `LocalizationProvider`, `useTranslation`, `useNumberFormat`, `LanguageSwitcher`, admin tabs; server-only helpers in `./server`, including `getServerTranslator` and `fetchLocalizationSeed` |
| Plugin API | `context.useTranslation()`, `context.useLocalizedHref()`, and `context.useNumberFormat()` on `IFrontendPluginContext`, and `ctx.translator` and `ctx.localizeHref` in a plugin page's server fetchers; keys scoped to the plugin id |
| Widget | `core:language-switcher` (widgets module catalog) |
| Log service | `tronrelic:localization` — missing-translation warnings land here |
| Menu | "Localization" under the System container; tab nodes in the `localization` namespace |

## How a Request Is Served

Every page lives under `src/frontend/app/[lang]/`. The Next.js middleware reads the public snapshot (cached 60 seconds, the same cache it keeps for the redirect map) and decides the language:

1. `/markets` is English. The middleware rewrites it internally to `/en/markets`; the address bar never changes.
2. `/zh/markets` is Chinese only when `zh` is enabled **and** a route covering `/markets` lists `zh`, whether published on the Routes tab or contributed by translated content such as a CMS page ([Content Routes](#content-routes)). Otherwise the whole path is treated as an English path, so it 404s, and a disabled language never takes over a page that already lives at `/zh/...`.
3. Public files (`/images/*.png`, `/plugins/*.js`, `/icon.png`) pass through untouched so Next.js can serve them.

The middleware sets the `x-tronrelic-language` request header to the language it chose and `x-pathname` to the path without the prefix. The `(site)` layout returns 404 for any request whose `[lang]` value the middleware did not set, which is what stops `/images/about` from rendering the `/about` page. The root layout fetches the snapshot and, for a non-English page, the catalog (both through the Next.js fetch cache), writes `<html lang dir>` and the `hreflang` links, and seeds `LocalizationProvider`. Components call `t(key, englishText)`; the same lookup runs on the server and in the browser, so hydration matches.

A language change is a change of the `[lang]` segment, so Next.js re-renders the root layout and the `<html lang>` attribute and surrounding chrome switch with it. The switcher uses plain links for the same reason.

## Rollout Workflow

1. **Languages tab** — add the language. It starts disabled; nothing changes for visitors. Open the row's prompt button and write the language's own translation guidance, such as its glossary and how to address the reader; see [AI Translation Suggestions](#ai-translation-suggestions). The row's pencil button edits the language's names and flag later: the native name and flag are what the public switcher shows, and the English name is what the admin pages show. Both names are limited to `MAX_LANGUAGE_NAME_LENGTH` (80) characters, and a change reaches the switcher within the 60-second cache. The flag is a country code such as `MX` or `BR`, or a subdivision code such as `GB-WLS`, chosen by the administrator because a language code does not name one country. The backend refuses a code this build has no flag for, and the form previews the flag and country name as it is typed. With no tree-shake list every `country-flag-icons` flag is available; a deployment's list limits the set, and the refusal then names the codes it includes (`describeUnsupportedFlag` in `@/types`). The module receives the set as `supportedFlags` from the generated `src/backend/lib/supportedCountryFlags.generated.ts`. See [configs/treeshake/README.md](../../../../configs/treeshake/README.md). A language with no flag works as before.
2. **Translations tab** — keys appear as the site renders them. Pick the language and translate, narrowing the list by namespace, status, published route, or text. A key whose English changed after its translation was saved shows as *stale*; when the old translation still fits, Save on that row confirms it unchanged. Each row shows the English above its editor; when two or more editors hold unsaved text, **Save all** in the panel header saves them in one request. The Suggest buttons fill editors from an AI model; see [AI Translation Suggestions](#ai-translation-suggestions).
3. **Content tab** — translate pages, blog posts, and other managed content. Pick a content type, a language, and a status (missing, stale, draft, published, or proposal waiting) to list the items still needing work, then press **Translate** on an item to open core's translation editor for it. Every type that sets `translation` on its `IManagedContentType` is listed, whether core or a plugin registered it. A content item needs no route on the Routes tab: its translated address goes live once its translation is published and the language is enabled, as [Content Routes](#content-routes) explains. For the editor itself, see [system-content-translations.md](../../../../docs/system/system-content-translations.md#admin-routes-and-editor).
4. **Routes tab** — publish the route pattern in the language. The missing count shows how many keys rendered on that route still lack a translation; "Show keys" opens the Translations tab filtered to them.
5. **Languages tab** — enable the language. Enabling is refused when existing CMS pages or menu URLs already start with `/<code>/`. The tab shows three sets of counts: **On published routes** covers the keys rendered on routes published in the language, the same keys the Routes tab counts; **All keys** covers every key the site has reported, including text seen only on pages not published in the language; **Content** covers every translatable content item, split into published, stale, drafts, and missing, with waiting proposals counted beside them. A gap between the first two is not an error. It is the work left before more routes can be published. When the content counts cannot be read, the column says "unavailable" and the rest of the tab keeps working.
6. Place the **Language switcher** widget (`/system/widgets`) so visitors can reach the translated pages. It renders nothing on English-only pages. Each entry shows the language's flag before its label; English, which has no language record, shows the United Kingdom flag (`GB`, fixed in `LanguageSwitcher.tsx`). The placement's **On phones** setting (`mobileDisplay`, default `flags`) shows flags only on pages 768px wide or narrower, using the same `body` container query as the mobile tab bar, so the switcher shrinks at the width the tab bar appears. The labels stay in the links as hidden text for screen readers, and a language with no flag shows its short code there instead.

A translated page that falls back to English for a missing key still renders; the frontend reports it and the backend logs a warning once per language and key per process (Logs tab).

## Switcher Click Tracking

The switcher's links cause a full page load, so in the traffic figures a visitor who chose Chinese looks the same as one who arrived at a `/zh/...` page from a search result. The switcher therefore reports each click itself. Clicking a language other than the current one calls `sendLanguageSwitch`, which posts `{ path, from, to, automated }` to `POST /api/localization/switches` through `sendJsonBeacon` (`navigator.sendBeacon`, falling back to a `keepalive` fetch), so the report survives the page unloading and never delays the link. A click on the current language is not a switch and is not sent.

`LanguageSwitchService` counts a click only when it is a real switch on that page. Both languages must be English or enabled, both must be published on a route covering the path, they must differ, and the browser must not report `navigator.webdriver`. A visitor on the traffic module's ignore list (`'traffic-ignore-list'`, resolved per request) is skipped. Every click gets a 204, counted or not, because the browser never reads the reply.

A counted click adds one to a counter keyed by UTC day, direction, and route pattern. It is stored against the published route pattern rather than the raw path, using the first covering route that lists the non-English language involved, so every key comes from a set an administrator controls and a caller cannot grow the collection by inventing paths or languages. The skips happen on arrival, so changing the ignore list later does not change counts already stored. The **Switches** tab reads them back as totals, a daily chart, and tables by direction and by route, over 7, 30, or 90 days.

## AI Translation Suggestions

Each row on the Translations tab has a Suggest button, and the panel header has **Suggest page**. Both send English text to an AI model and place its translations in the editors. **Nothing is saved**: the administrator reviews the text and saves the rows they accept.

| | |
|---|---|
| Per-row button | Translates that row, replacing whatever its editor holds |
| Suggest page | Translates every *missing* or *stale* row on the current page that has no unsaved text, in **one** request (at most `MAX_TRANSLATION_SUGGESTION_KEYS`, 50, the page size), so terms stay consistent across the batch |
| Settings tab | The shared system prompt (tone and rules that hold in every language) and the provider and model. A null provider means the active one; a null model means the provider's default |
| Language prompt | `ILanguage.translationPrompt`, edited from each row on the Languages tab: guidance for that language only, such as "TRON is always 波场". Appended to the shared prompt under a heading naming the language whenever a Suggest button translates into it, by this module and by core's content translation alike. Empty means the shared prompt alone. At most `MAX_LANGUAGE_PROMPT_LENGTH` (4,000) characters |
| Toast | The model's remarks on the batch, its per-key notes, keys it skipped, and the cost the provider reported (`costUsd`) with token counts. Stays open when there are notes |

`TranslationSuggestionService` resolves the provider through the `'ai-providers'` registry at request time: `getProvider(id)` when Settings names one, which fails with 503 rather than falling back if that provider is gone, otherwise `getActive()`. It calls `query()` with `toolAllowlist: []`, `expandVariables: false`, and `thinkingBudget: 0`, because the English comes from the site and plugins and must not be able to invoke a tool or expand a `{%variable%}`. The prompt (built in `translation-suggestion-prompt.ts`) sends the strings as JSON data with numbered ids, includes a stale row's previous translation as context, and asks for a JSON reply. The parser drops entries with unknown ids or empty text, reports their keys as unanswered, and adds a note when a translation dropped a `{placeholder}` the English has. Only an `end_turn` or `stop_sequence` stop is parsed; any other stop reason (`refusal`, `max_tokens`, `tool_use`, `pause_turn`) is reported as a 502, so an unfinished run never fills the editors. Every run is logged under `tronrelic:localization` with the actor, model, token usage, and cost.

The output budget is sized to the batch and the target language: a base for the JSON wrapper, an allowance per key, and one token per English character, with more for a script that tokenizes poorly, such as Vietnamese or the Indic scripts (`languageOutputFactor` in `src/backend/services/`). It is capped at the chosen model's own output limit as the provider reports it, or at 16,000 tokens when the provider's default model is in use, because its limit cannot be read (`resolveAiOutputBudget` in the same directory, shared with core's content translation). The request timeout grows with that budget, up to ten minutes. A failed run's log entry records the budget and where its ceiling came from, together with the stop reason, token usage, and the length of the visible reply, so a cut-off reply can be read against the ceiling that cut it and against how much of the budget the model spent before writing.

Choosing the provider, accepting only a finished answer, and adding the target language's prompt to the system prompt are shared with the core content translation Suggest button, in `src/backend/services/resolveAiProvider.ts`, `src/backend/services/runIsolatedAiQuery.ts`, and `src/backend/services/composeTranslationSystemPrompt.ts`, and the toast body is the shared `SuggestionSummary` component. The two features keep separate shared prompts and model choices, and both panels sit on the Settings tab: this module's for interface text, and core's **Content translation** panel for pages and every other content type. The language prompt is one value both features use, so a glossary written once applies to interface text and page bodies alike. Rules for one language belong in its prompt rather than in a shared one, where every other language's requests would carry them too.

The cost is the provider's figure after the run. There is no estimate beforehand, because `IAiProvider` has no pricing method and per-model rates live inside the provider plugin. The suggestion route has its own limit of 20 requests a minute on top of the admin limiter, since each one is a paid call.

## AI Tool

`localization-get-status` lets an AI agent answer "how are our languages doing" without an operator opening this page. It registers in `run()` through `registerLocalizationAiTools` in `ai-tools.ts`, which watches `'ai-tools'` because that registry is published in the ai-tools module's own `run()`. It reads through the same service methods as the tabs, so the tool and the page report the same figures, and it never writes.

| View | Backing read | Returns |
|---|---|---|
| `languages` (default) | `listLanguages`, `getPublicConfig` | Each language's names, `enabled`, `servedRoutes` (routes in the public snapshot listing it, translated CMS pages included), and translated/stale/missing counts as `siteWide` and `publishedRoutes` |
| `routes` | `listRoutes` | Routes-tab routes with `keyCount` and `missingByLanguage`, paged with `limit`/`offset` |
| `switches` | `LanguageSwitchService.getStats` | Switcher clicks over `days` (default 30, at most 90) |
| `keys` | `listTranslations` | One page of keys for a required `language`, filterable by `status`, `route`, and `namespace`; source and translation cut at 300 characters |
| `prompt` | `getLanguage` | The full `translationPrompt` of a required `language`, with its `length` and `maxLength` (`MAX_LANGUAGE_PROMPT_LENGTH`); an unknown code is an error, while an empty string means the language has no guidance. The shared system prompts on the Settings tab are not returned |

The `languages` view reports only `hasTranslationPrompt`, because each prompt can run to 4,000 characters; an agent reads the text one language at a time through `prompt`, which lets it review or draft changes to a language's glossary. Two fields are deliberately left out of every view: each key's `routes` list, which holds paths from visitor URLs, and a translation's `updatedBy` account id. The prompt text is visible to every user group an admin grants the tool to on `/system/mcp`, so keep anything not meant for those groups out of it. The tool declares `surfacesUntrustedContent` because a key's English source is whatever a component passed to `t()`, and plugins pass labels built from outside data such as market names. The same declaration makes the governor label a returned prompt as data, which matters because the prompt is itself written as instructions to a translating model. It is a free, reversible, non-secret read, so it passes the MCP safety floor and an admin can grant it to any group on `/system/mcp`. Visitor counts for translated pages come from the traffic module's `tronrelic-query-traffic-breakdown` tool with dimension `pages` and a `pathPrefix` such as `/zh`.

## Translating Text in Code

Core components: `const { t } = useTranslation();` from `modules/localization` (namespace `core`). Plugins: `const { t } = context.useTranslation();` (namespace is the plugin id). Write the English text at the call site and keep the key stable when only the wording changes, so existing translations are flagged stale rather than lost:

```tsx
const { t } = context.useTranslation();
return <layout.PageHeader title={t('page.title', 'Energy Markets')} subtitle={t('page.count', '{count} markets', { count })} />;
```

Server code that cannot call a hook, chiefly a page's `generateMetadata`, uses `getServerTranslator(params)` from `modules/localization/server`. It returns the same translator, built from the same seed the root layout uses, and its `language` is the value to pass to `buildMetadata`, so a translated page sends search engines a translated title and description. The category landing branch of `generateMetadata` in `app/[lang]/(site)/[...slug]/page.tsx` is the working reference:

```tsx
const [{ siteUrl }, { t, language }] = await Promise.all([getServerConfig(), getServerTranslator(params)]);
return buildMetadata({ siteUrl, language, title: t('example.meta.title', 'Example Page'), path: '/example' });
```

A `generateMetadata` that needs the language but no translated text calls `resolveMetadataLanguage(params)` from the same module and passes the result to `buildMetadata`. Either way, a translated page's canonical URL names its own address. A canonical URL pointing at the English page would tell search engines the translation is a copy to drop.

The translator `createTranslator` and `getServerTranslator` return is an `ICatalogTranslator`: the shared `ITranslator` plus `has(key)`, which says whether the catalog holds a translation for the key without reporting the lookup. Use it only where an English fallback would be worse than other text, as the landing page search title does; see the [Menu README](../menu/README.md#node-semantics). Plugins build their own translators and do not get `has`.

A plugin page's `serverDataFetcher` and `serverMetadataFetcher` get that translator on `ctx.translator`, bound to the plugin's namespace. `buildServerDataContext` in `src/frontend/lib/` builds it for both routes that run them. A plugin page that is published in another language returns its title, description, and structured data from `serverMetadataFetcher`, because the static fields on its page config are never translated. See [plugins-seo-and-ssr.md](../../../../docs/plugins/plugins-seo-and-ssr.md#translating-metadata).

Pass values as `{name}` placeholders instead of concatenating, so a translator can move them. There is no plural support; use separate keys. `t()` writes a number placeholder with `String(value)` and never groups it, because a placeholder may be a year, a block height, or an id; format a figure yourself before passing it.

**Numbers are written through one formatter.** Spanish, Portuguese, Russian, and Vietnamese readers use a comma as the decimal mark, so an English "1,234" reads to them as about 1.2. Components call `const { format } = useNumberFormat()` from `modules/localization`, and plugins call `context.useNumberFormat()`; code outside a component calls `formatNumber(value, language, options)` from `@/types`. Each takes a style from `NumberFormatStyle`: `decimal` (the default, the same output as `toLocaleString()` in that language), `integer`, `percent` (a fraction, so `0.25` is "25%"), `compact` ("1.2M"), and `id`, which writes plain digits in every language so a block height or timestamp can be copied into a search. Write a currency symbol around the formatted number yourself.

With no argument the formatter follows the page's language. Pass `'en'`, as in `useNumberFormat('en')`, to keep figures in English on a page whose other figures are not yet formatted through it, because a page mixing two number styles is harder to read than one in English throughout. Public figures are pinned this way today and will follow the page one whole page at a time. Never call `toLocaleString()` or `new Intl.NumberFormat()` with no locale: the server formats in its own default and the browser in the visitor's, so the page fails to hydrate for anyone whose browser is not set to English. `numberFormatting.test.ts` in `src/frontend/modules/localization/lib/__tests__/` fails on any such call in public frontend code; admin pages and `ClientTime` are excluded. Backend code producing visitor-facing text calls `serviceRegistry.get<ILocalizationService>('localization')?.translate(namespace, key, language, englishText, params)`.

**Links keep the visitor in their language.** Stored links, such as menu URLs, are unprefixed, so on a Chinese page a link to `/markets` would drop the visitor back into English. Prefixing every link is not safe either, because `/zh/x` returns 404 unless `x` is published in Chinese. `localizeHref(href, language, config)` in `@/types` applies the middleware's rule: it adds the prefix only when the target is live in the page's language, keeps any query string or fragment, and leaves English pages and off-site links alone. Client components call `const localize = useLocalizedHref()` and render `href={localize(url)}`, plugins call `context.useLocalizedHref()`, plugin server fetchers call `ctx.localizeHref`, and server components build the same function from `fetchLocalizationSeed(lang)`. Menus (`MenuNavClient`), category landing pages, and page and post bodies (below) use it today. Other links across the site are still unprefixed and should adopt it as they are touched. A localized link can still change language, because a target not published in the page's language keeps its English address, and a language change needs a full page load. `canNavigateInPage(href, language, config)` in `@/types` answers whether a link may use in-page navigation; `SiteLink`, published to plugins as `context.ui.Link`, applies it and renders a plain `<a>` otherwise.

**Links inside a page or post body are localized when the body is rendered.** A body reaches the frontend as one block of sanitized HTML, and a translation keeps the links its English source had. Those are often absolute URLs such as `https://tronrelic.com/resource-markets`, because blog posts are written that way so their links survive syndication, and `localizeHref` leaves absolute URLs alone. `localizeHtmlLinks(html, language, config, siteUrl)` in `@/types` rewrites each anchor's `href` with `localizeSiteHref`, which applies the `localizeHref` rule to root-relative paths and to absolute URLs on the site's own origin, keeps an absolute link absolute, and leaves a link that already names a live language version, such as `/ru/markets`, as written. The catch-all route calls it on a CMS page body, and `context.ui.EmbeddedContent` calls it on every body a plugin renders, so stored bodies and translations need no editing. Both read `siteUrl` from the localization seed (`ILocalizationSeed.siteUrl`), which `fetchLocalizationSeed` fills from `getServerConfig()`, because a client component cannot read the runtime configuration while the server renders it. The anchors are read with `rewriteAnchorHrefs`; see the [Markdown README](../markdown/README.md#links-in-the-output).

**Operator-written widget blocks can be translated too.** A `core:raw-html` placement with a translation key renders through `t()` as `core` key `widgets.rawHtml.<key>`, so the whole block is translated here as one entry. See the [Widgets README](../widgets/README.md#core-catalog). Every placement's heading is translatable without any setup, as `core` key `widgets.placement.<placementId>.title`, and its heading link is localized.

**Only text rendered on the server is reported.** Text that only appears after an interaction (a modal, a toast) is translated if a translation exists, but its key is not discovered automatically — add it on the Translations tab.

**Content is translated by the core content service, not here.** Page bodies, blog posts, and other managed content are content rather than interface text, so their translations are a capability of managed content: core keeps their state and runs their editor, and each content type stores its own translated text. This module stores nothing for content. Its **Content** tab lists every translatable item of every type through core's `/api/admin/content` routes (`translatable-types` and `/:typeId/translation-items`) and opens core's editor, `ContentTranslations`, for the item chosen. Each owner's admin page keeps its own **Translations** button and opens the same editor, such as a page's on `/system/pages`; see [system-content.md](../../../../docs/system/system-content.md#translations). The Content tab passes the editor no Markdown preview, because each type renders its Markdown its own way and core has no renderer shared by every type, so the preview is offered only from an owner's page that supplies one. The Languages tab's **Content** column reads `translation-progress` for the listed languages. When core reads only part of a type, because it holds more items than one read covers, the response sets `truncated`: the Content tab's count line then says the oldest items were left out, and the Languages tab's header says the content counts are partial. An item with a published translation into a language joins this module's snapshot automatically; see [Content Routes](#content-routes). Do not publish a CMS page's route on the Routes tab, and do not publish a broad pattern such as `/*` or `/:slug` that covers one: the snapshot merges every matching pattern's languages, so the middleware, switcher, `hreflang` links, and sitemap would advertise a language the page has no translation in, and requests in that language return 404 until it does.

## Content Routes

Bootstrap injects `listContentRoutes`, a function returning addresses other components publish in other languages on their own. It is the core content service's `translations().listLocalizedRoutes()`: every exact path a translatable content type serves an item at, such as a CMS page's slug and old slugs, for items with a published translation, with those translations' languages. `LocalizationService` merges them with the Routes tab's routes by pattern, filters both to enabled languages, and serves the result as one snapshot, so the middleware, `hreflang` links, sitemap, language switcher, and `localizeHref` treat a translated page like a published route. The Routes tab and its counts show only the routes administrators published there.

The core content service calls `LocalizationService.invalidate()` after a translation change, and the pages module after a page change that can alter what is served, each through a closure bootstrap gives it. Because an approval from the curation queue can finish after it asks for the rebuild, a snapshot that includes content routes is also rebuilt once it is 60 seconds old. A failure in the source is logged as a warning and the snapshot is built without content routes, so the published routes keep working; the next rebuild retries.

## Public REST

| Method | Path | Notes |
|---|---|---|
| GET | `/api/localization/config` | `ILocalizationPublicConfig`: enabled languages, each with its `flag`, and routes with their enabled languages only. `Cache-Control: public, max-age=60` |
| GET | `/api/localization/catalog/:language` | `ITranslationCatalog`. Empty for `en`. Same cache header |
| POST | `/api/localization/observations` | `{ observations: ITranslationObservation[] }` → 204. **Frontend container only**: refused (403) when any proxy header (`x-forwarded-for`, `x-real-ip`, `cf-connecting-ip`, `forwarded`) is present or the peer is not a private address. Rate-limited 600/min |
| POST | `/api/localization/switches` | `ILanguageSwitch` → 204 whether or not it was counted. Public, from visitors' browsers. Rate-limited 30/min per address. See [Switcher Click Tracking](#switcher-click-tracking) |

Observations are validated: the namespace must be `core` or a discovered plugin id, keys match `^[A-Za-z0-9_.:-]{1,200}$`, sources are capped at 4,000 characters, batches at 200, and the collection at 20,000 keys.

**How a key is tied to a route.** The admin counts attribute a key to a route only when one of the key's remembered paths (`routes[]`) matches the route's pattern, so both caps on those paths protect published routes. The frontend (`observationReporter.ts`) reports each key with at most five paths per server process, except that a path covered by a published route the key has not yet been reported on is always reported, once per route per process. The backend keeps at most 20 paths per key; when a new path overflows the list, `selectRoutesToDrop` drops the oldest paths first but keeps the newest path matching each published pattern, so header and menu keys seen on thousands of address pages stay attributed to every published route. The frontend only knows routes published in an *enabled* language, so for a language that is still disabled the five-path cap applies as before; visit the route once after enabling the language if its counts look short.

## Admin REST

All under `/api/admin/system/localization`. Errors: 400 validation, 404 not found, 409 conflict, 502 unusable AI reply, 503 no AI provider, each with `{ error }`.

| Method | Path | Body / query | Returns |
|---|---|---|---|
| GET | `/languages` | — | `{ languages: ILanguageSummary[] }` with site-wide translated/stale/missing counts and the same counts over published routes in `publishedRoutes` (`ITranslationProgress`) |
| POST | `/languages` | `{ code, name, nativeName, direction?, flag?, translationPrompt? }` | `{ language }` 201; starts disabled; `en` refused; `flag` is stored upper-cased and must be empty or a code with a flag |
| PATCH | `/languages/:code` | `{ name?, nativeName?, direction?, flag?, translationPrompt?, enabled? }` | `{ language }`; enabling refused (409) when known paths start with `/<code>`; an empty `flag` removes the flag and an empty `translationPrompt` removes the language's guidance |
| DELETE | `/languages/:code` | — | 204; deletes its translations, removes it from routes, drops emptied routes |
| GET | `/routes` | — | `{ routes: ILocalizedRouteSummary[] }` with `keyCount` and `missingByLanguage` |
| POST | `/routes` | `{ pattern, languages }` | `{ route }` 201 |
| PATCH | `/routes/:id` | `{ pattern?, languages? }` | `{ route }` |
| DELETE | `/routes/:id` | — | 204 |
| GET | `/namespaces` | — | `{ namespaces: ITranslationNamespaceSummary[] }` |
| GET | `/translations` | `language` (required), `namespace`, `status`, `search`, `route`, `limit` ≤ 200, `offset` | `ITranslationPage` |
| PUT | `/translations` | `{ namespace, key, language, text }` | `{ translation }`; key and language must exist |
| PUT | `/translations/batch` | `{ language, translations: [{ namespace, key, text }] }` (1–200) | `{ translations }`; every entry is checked before any is written, so one bad entry saves nothing. Backs **Save all**, which would otherwise spend one admin rate-limit slot per row |
| DELETE | `/translations` | `?namespace&key&language` | 204 |
| POST | `/keys` | `{ namespace, key, source }` | `{ key }` 201, `origin: 'manual'` |
| DELETE | `/keys` | `?namespace&key` | 204; deletes its translations too |
| GET | `/settings` | — | `{ settings: ILocalizationSettings }`, with the default system prompt before the first save |
| PATCH | `/settings` | `{ systemPrompt?, providerId?, model? }` | `{ settings }`; changing `providerId` without `model` clears the model |
| GET | `/switches` | `days` (default 30, clamped 1–365) | `ILanguageSwitchStats`: `total`, `byDay` (every day in the window, zero-filled), `byPair` and `byRoute` (most used first), `windowStart`/`windowEnd` |
| POST | `/translation-suggestions` | `{ language, keys: [{ namespace, key }] }` (1–50 keys) | `ITranslationSuggestionResult`; saves nothing. Limited to 20 a minute |

Every change visitors could see clears the read service's in-memory snapshot; the frontend caches pick it up within 60 seconds.

## Route Pattern Syntax

Literal segments match exactly, `:name` matches one segment, and a final `*` matches one or more remaining segments (`/blog/*` covers `/blog/a` and `/blog/a/b`, not `/blog`). A trailing slash is ignored. `matchRoutePattern` in `@/types` is the single implementation the middleware, layout, switcher, sitemap, and admin counts share.

## Storage Schema

| Collection | Unique index | Fields |
|---|---|---|
| `module_localization_languages` | `code` | `code`, `name`, `nativeName`, `direction`, `flag` and `translationPrompt` (each absent on languages added before it existed, read as empty), `enabled`, `createdAt`, `updatedAt` |
| `module_localization_routes` | `pattern` | `_id`, `pattern`, `languages[]`, `updatedAt` |
| `module_localization_keys` | `(namespace, key)` | `namespace`, `key`, `source`, `routes[]` (≤ 20, newest first), `origin`, `firstSeenAt`, `lastSeenAt`, `sourceChangedAt` |
| `module_localization_translations` | `(namespace, key, language)`; plus `language` | `namespace`, `key`, `language`, `text`, `updatedAt`, `updatedBy` |
| `module_localization_settings` | `key` (always `'settings'`) | `key`, `systemPrompt`, `providerId`, `model`, `updatedAt`, `updatedBy` |
| `module_localization_switch_daily` | `(day, from, to, pattern)` | `day` (UTC `YYYY-MM-DD`), `from`, `to`, `pattern`, `count` |

A translation is *stale* when `translations.updatedAt < keys.sourceChangedAt`. Stale translations are still served.

## Source Map

| File | Purpose |
|---|---|
| `LocalizationModule.ts` | `IModule`: builds services in `init()`; publishes `'localization'`, mounts routers, registers menu nodes and the AI tool in `run()` |
| `ai-tools.ts` | The read-only `localization-get-status` tool and its `'ai-tools'` registry watch |
| `services/localization.service.ts` | `LocalizationService` singleton (`ILocalizationService`); in-memory snapshot and catalogs, cleared by `invalidate()` |
| `services/localization-admin.service.ts` | Language, route, key, and translation management; all validation |
| `services/translation-observation.service.ts` | Intake of reported keys; missing-translation warnings; `selectRoutesToDrop`, which trims a key's path list without losing its published routes |
| `services/translation-key-rules.ts` | Key pattern and length caps shared by both write paths |
| `services/localization-settings.service.ts` | The settings document: system prompt, provider, model, and the default prompt |
| `services/translation-suggestion.service.ts` | Resolves the AI provider, runs the translation request, logs usage and cost |
| `services/translation-suggestion-prompt.ts` | Pure prompt builder and reply parser |
| `services/language-switch.service.ts` | Validates switcher clicks against the public snapshot, increments the daily counters, folds them into `ILanguageSwitchStats` |
| `api/isInternalServiceRequest.ts` | The frontend-container check guarding the observation route |
| `api/*.controller.ts`, `api/localization.routes.ts` | Thin HTTP adapters |
| `database/` | Document shapes, collection names, `ensureLocalizationIndexes` |

Bootstrap (`src/backend/index.ts`) injects `listKnownPaths` (CMS page slugs plus `main` menu URLs) for the enable check, `listKnownNamespaces` (`core` plus plugin manifest ids) for observation validation, and `listContentRoutes` (translated content addresses from the core content service) for the snapshot.

## Further Reading

- [frontend.md](../../../../docs/frontend/frontend.md#pages-live-under-the-lang-segment) — the `[lang]` route folder and the rule for rendering text through `t()`
- [plugins-frontend-context.md](../../../../docs/plugins/plugins-frontend-context.md) — `context.useTranslation()` for plugin pages and widgets
- [Widgets README](../widgets/README.md) — the `core:language-switcher` widget
