# Managed Content Translations

This document is the contract for a managed content type that can be translated: what the type supplies, what core does for it, how a proposed translation is reviewed, how every translatable item is listed and counted for the localization page, and the admin routes and editor. For managed content itself, meaning review, the two stored versions, soft deletion, and the veto hooks, see [system-content.md](./system-content.md).

## Why This Matters

Any managed type can be translated, and core runs the workflow for all of them, so a content type does not build its own copy of the stale check, the AI Suggest request, the editor, or the list of translated URLs. A type opts in by setting `translation` on its `IManagedContentType` to an `ITranslatableContentType`. An item is served in a language only while it has a published, live translation into it. There is no fallback to English under a translated URL, because serving English text under a translated `<html lang>` and `hreflang` links is what translations exist to prevent.

## How It Works

### Storage is split in two

Core keeps each translation's state in its own `content_translations` collection: the item and language, `published`, `custom`, `sourceHash` (a fingerprint of the English text it was saved against), who changed it and when, and soft deletion. It stores no translated text. The content type keeps the translated values in a collection of its own, usually through the store `IContentService.translations().createValueStore(database, collectionName)` hands out, which is bound to the type's own database so a plugin's collection is prefixed like the rest of its storage. Core never writes into that collection; the type's `writeTranslation` and `readTranslations` call the store.

A proposed translation follows the same split. Its text waits in the type's own collection, on the same document as the served text (`proposedValues` beside `values`), the way an English edit waits beside the approved version. Its review state lives in core's `content_translation_proposals` collection: the item, language, `holdId`, open queue item, the English fingerprint it was translated from, and who proposed it.

### What the content type supplies

| Member | Purpose |
|---|---|
| `translatableFields` | The fields a translation carries, as `ITranslatableField` (`name`, `label`, `kind`, `required`, optional `hint`). The kind is `text`, `multiline`, `markdown`, `string-list`, or `url`. A `url` field, such as a social image, is never sent to the model and never counts toward the stale check. Append new fields rather than reordering: the order fixes the fingerprint |
| `extractTranslatable(item)` | The English values of those fields, read from an item. Pages strips the frontmatter from its body here |
| `listPublicPaths(item)` | The exact paths an item is served at, or an empty list when the type's own rules hide it. Core drops any path containing `:` or `*`, which the localization snapshot would read as a route pattern |
| `readTranslations`, `writeTranslation` | Load and store translated values, normally by calling the store |
| `onTranslationChanged(id, language)` | Drop anything the type caches for the translated URL, such as a rendered page. Must not throw for a cache failure |
| `proposals` (optional) | An `ITranslationProposals`: `validate` (the type's own value rules, run when a proposal is made), and `read`, `write`, `clear` for the held text. A type using the core store builds it with `createValueStoreProposals(store, validate)` from `@/types`; a plugin, which may only import types, binds the store's `readProposed`, `writeProposed`, and `clearProposed` itself. Without it, every proposal for the type is refused with `forbidden` |

### What core does

A curator's change is not reviewed. Only a curator may save, delete, or restore a translation, and the change is live at once; anyone else calling those methods is refused with `forbidden`. Anyone else may propose one instead; see [Proposed translations](#proposed-translations). A save validates the values against the field list, runs `content.beforeUpdate` with `language` set and the `IContentTranslationWrite` as `input`, stores the values through the type, and records the English fingerprint, which clears the stale flag. Deleting and restoring run `content.beforeDelete` and `content.beforeRestore`. Every change calls the type's `onTranslationChanged` and asks the localization snapshot to rebuild.

The English text translators work from is the version visitors are served, or the latest edit when nothing is served yet. An English edit waiting for review is never shown to translators, because a curator may reject it; the editor is told a `pendingEdit` exists instead. A translation is `stale` when the English fingerprint has changed since it was saved. A stale translation is still served.

### Custom translations

A language version may differ from the English on purpose, for cultural reasons or to target the searches its readers make. A curator marks such a version `custom`, by the Custom switch in the editor or `custom` on `IContentTranslationWrite`. A custom translation is never `stale`, and no longer blocks approval of a proposal when the English changes. `englishChanged` still reports that the English moved since the version was saved, so the editor can show a quiet reminder that a fact may need the same change. A save that leaves `custom` out keeps the current setting.

`readPublicTranslation(typeId, id, language)` returns the item at its served version with the translated values, or null when either is not served. `listPublishedTranslationIds(typeId, language)` returns the ids of items with a published, live translation into a language, so a translated index page, such as a blog's `/zh/blog`, can list, page, and search just those in the type's own storage. The type applies its own visibility rule, such as a page's `published` flag, and lays the values over the item itself. `listLocalizedRoutes()` collects every published, live translation's paths across all translatable types; bootstrap hands it to the localization module as `listContentRoutes`.

The Suggest request sends the English values of every non-`url` field to the AI provider chosen in the content translation settings, as JSON data the prompt tells the model not to follow, with no tools and no `{%variable%}` expansion. A stale existing translation goes along so the model updates it. The output budget is sized to the English text and the target language: one token per English character, and more for a script that tokenizes poorly, such as Vietnamese or the Indic scripts. It is capped at the chosen model's own output limit as the provider reports it, or at 16,000 tokens when the provider's default model is in use, because its limit cannot be read. The request timeout grows with that budget, up to ten minutes. A failed run's log entry records the budget and where its ceiling came from, together with the stop reason, token usage, and the length of the visible reply. The request saves nothing; `url` fields carry over from the existing translation. A suggestion that adds a TRON address or a link to another site that the English does not contain is refused, by the same `findTranslationMismatches` rules a proposal faces, because "Translate all" publishes suggestions with no one reading them first. One settings document serves every type and is edited on the System → Localization Settings tab, next to the separate settings for interface text. The target language's own translation prompt, edited on the Localization Languages tab, is added after the shared system prompt, so a language's glossary applies to content and interface text alike.

### Suggestions run in the background

A long item takes the model minutes, and Cloudflare answers 524 for a request that stays silent for about two. The Suggest route therefore starts a job and answers at once, and the browser asks for the job every five seconds until it finishes. Never make a route wait for the model. `ContentTranslationSuggestionJobs` runs the jobs and keeps the latest one per item and language in `content_translation_suggestion_jobs`.

Each run is paid for, so a second request for the same item and language joins the run already going, and a finished result is kept until a translation is saved in that language, a newer run replaces it, or seven days pass. The editor follows a running job or offers an unused result when the language is opened again. **Translate all** sends `reuse: true`, which accepts an unused result as long as the English has not changed since. A result whose English has changed is refused, because saving it would record it as up to date. Jobs run inside the backend process, so a restart ends them, and startup marks them failed.

The five-second interval is chosen for the admin limiter, which allows all `/api/admin/content` routes together 60 requests a minute per IP address. One job uses 12. A check that is refused or fails is retried for about two minutes before the editor gives up.

### Proposed translations

`proposeTranslation(typeId, id, language, { values, sourceHash, source, custom }, actor)` holds a new or corrected translation for curator review, so a caller who is not a curator, such as the `content-propose-translation` AI tool, can change a translated version without anything going live unreviewed. `getTranslationContext(typeId, id, language)` returns what such a caller works from: the served English, its fingerprint, the served translation if any, and whether a proposal is already waiting. It holds only what a visitor can read.

A proposal is refused, before anything is stored, when:

| Refusal | Why |
|---|---|
| The type sets no `proposals` | `forbidden`; the type has not opted in |
| The language is not enabled | Approved drafts would pile up unseen and all go live the day it is switched on |
| The item is not served to visitors | `not-found`; a proposal translates only English that visitors read |
| `sourceHash` differs from the served English | `source-changed`; a translation of older text would be recorded as current |
| The translation is soft-deleted | `deleted`; a curator restores it first |
| A value breaks the field list or the type's `validate` | Checked now, so it cannot fail after a curator approves it |
| It adds a TRON address or a link to another site that the English does not contain | A curator may not read the language well enough to see a swapped address or affiliate link. A link counts as external unless it is a plain path on this site: a scheme, a leading `//` or backslash, or a `&` that a character reference could decode into one all make it external. An address counts wherever it appears, a link target included, because site routes such as `/tools/approval-checker?address=T...` prefill the wallet they are given. See `findTranslationMismatches.ts` |
| A `content.beforeUpdate` handler aborts | `vetoed`. The hook runs at proposal time with `language` set, and not again at approval |

Every other difference from the English is allowed, because language versions may differ on purpose: a number only one side has, a link to this site only one side has, and an address or external link the translation leaves out. A site link under the translation's own prefix, such as `/ru/markets`, matches `/markets`, and a group of thousands written with a plain space, as in Russian `10 000`, matches `10,000`. These differences are returned to the proposer as `differences` and listed on the queue item, one "Differs from the English" row each, recomputed against the English visitors read when the item is opened.

A proposal may also ask for the translation to be marked custom (`custom: true`) or returned to tracking the English (`custom: false`). The queue item states what approving will do to the setting, and approval applies it. A proposal whose approved translation will be custom is not refused at approval when the English changed after it was made.

`url` fields are not proposable: the saved translation's values carry over. The proposal is held under its own curation type, `core:content-translation`, registered by core with the provider id `core`. It cannot use the binding generated for the item's type, because that binding keeps one hold per item on the item's row, approves by promoting the English working version, and inherits `publishesToSinks`, which would post an approved blog translation to X or Telegram again. The translation binding never publishes to sinks. Each proposal gets a fresh `holdId`, and at most one is open per item and language: a newer proposal replaces the text and rejects the older queue item as `system:translation-superseded`, so the text a curator approves is always the text the queue showed.

Approval writes the proposed text through the type's `writeTranslation`, records the proposal's English fingerprint, and keeps the translation's `published` state. A language with no saved translation is saved as a draft, so only a curator can publish an item in a language for the first time, which is what adds its translated URL, `hreflang` links, and sitemap entries. Approval is refused with `deleted` or `source-changed` when the item or translation was deleted, or the English changed and the approved translation would not be custom, after the proposal was made; the queue has recorded the decision by then, so the proposal is dropped. A rejection drops it too. A curator's direct save or delete of the same translation drops an open proposal and rejects its queue item in the curator's name. An approval fires `content.published` with `typeId` `core:content-translation`, because a translation going live is a publication; a subscriber that should not react to translations filters on it.

The queue shows the proposed text of the Markdown field as the body, the other fields, the English title, and who proposed it as details, and compares the proposal with the translation visitors read now. A language with no served translation gets the `none` baseline.

### Listing every translatable item

The localization page lists and counts translations of every translatable type from one place, so an operator does not have to visit each content owner's admin page to see what a language still lacks. Three service methods serve it, and none of them reads translated text.

| Method | Returns |
|---|---|
| `listTranslatableTypes()` | Every registered type that sets `translation`, core's and every plugin's, as `ITranslatableContentTypeSummary` (`typeId`, `label`, `itemCount`), ordered by label. A type appears as soon as it registers, with nothing to configure |
| `listTranslationItems({ typeId, language?, status?, limit?, offset? })` | `IContentTranslationItemPage`: one page of the type's live items, most recently changed first, each with its `title` from the type's `describe({ id })` (the content id when `describe` gives no title or throws), its first exact `publicPath` from `listPublicPaths`, and its `statuses`. `limit` defaults to 50 and is capped at `MAX_CONTENT_TRANSLATION_PAGE_SIZE` (100). `truncated` is true when the scan cap below left the type's oldest items out |
| `summarizeLanguages(languages)` | One `IContentTranslationProgress` per distinct language, in the order given: live items across every type, split into `published`, `stale`, `drafts`, and `missing`, with `proposals` counted apart. `truncated` is true on every entry when the scan cap left any type's oldest items out |

Every item is in exactly one state per language, and the `ContentTranslationFilter` passed as `status` selects by it. A live translation whose English changed is `stale`, published or not; otherwise it is `published` or `draft`. A soft-deleted translation, a proposal with no saved translation, and no translation at all are `missing`, because visitors are served nothing in that language. A custom translation is never stale. The `proposal` filter matches an item with a proposal waiting in the language, whatever the translation's state. The counts and the filter use the same statuses the admin list badges show, so a count on the Languages tab always matches the length of the filtered list it leads to.

A status other than `all` needs a language, checked like any translation's language, and the whole type is placed before the page is cut, so `total` covers every page. Soft-deleted items are never listed or counted. `IContentService.list` orders by creation, so each listing reads the type's live core rows and sorts them by `updatedAt`. One request reads at most `MAX_CONTENT_TRANSLATION_SCAN` (2,000) items of a type, defined in `content-translation-service.ts`, because placing an item means reading its English text for the stale check. A type larger than that is judged by its most recently created items, the service logs a warning, and both responses set `truncated`, so the Content tab and the Languages tab say their list or counts are partial instead of presenting them as complete.

### Admin routes and editor

| Method | Path under `/api/admin/content` | Notes |
|---|---|---|
| GET | `/translatable-types` | `{ types }`: `ITranslatableContentTypeSummary[]`, every translatable type with its live item count |
| GET | `/translation-progress?languages=zh,es` | `{ progress }`: `IContentTranslationProgress[]`, one per distinct code in the order given. 400 for a malformed code or `en`; an absent list counts nothing |
| GET | `/:typeId/translation-items?language&status&limit&offset` | `IContentTranslationItemPage`. 400 for an unknown `status`, a status other than `all` without a `language`, a malformed language, or a non-numeric `limit` or `offset` |
| GET | `/:typeId/translation-status?ids=a,b` | `{ statuses }`: each listed item's `IContentTranslationStatus[]` (language, published, stale, custom, deleted), for an admin list. Reads no translated text; at most `MAX_TRANSLATION_STATUS_IDS` (200) ids |
| GET | `/:typeId/:id/translations` | `IContentTranslationOverview`: the English source with its field list, and every translation including deleted ones |
| PUT | `/:typeId/:id/translations/:language` | Body `IContentTranslationWrite` (`{ values, published, custom? }`). Creates or replaces; `custom` left out keeps the current setting. `forbidden` 403 for the service token |
| DELETE | `/:typeId/:id/translations/:language` | 204, soft delete |
| POST | `/:typeId/:id/translations/:language/restore` | `{ translation }` |
| POST | `/:typeId/:id/translations/:language/suggest` | Starts a background suggestion and answers 202 with `{ job }` (`IContentTranslationSuggestionJob`). Body `{ reuse? }`. Saves no translation. A missing AI provider or an unusable answer is reported on the job. 20 a minute |
| GET | `/:typeId/:id/translations/:language/suggest` | `{ job }`: the latest suggestion job for the item and language, or null. Polled every five seconds while a job runs |
| GET, PATCH | `/translation-settings` | `{ settings }` (`IContentTranslationSettings`) |

The one-segment routes are declared before the `/:typeId/...` routes in `content-translations-admin.ts`, so a type id never captures them, and this is the only router mounted at `/api/admin/content`.

The editor is `ContentTranslations` from `src/frontend/modules/content`: one input per declared field with the English value beside it, and Published and Custom switches. A type's admin page mounts it for one item and may pass `renderPreview` for its Markdown field. A custom version shows a green "Custom" badge with a tick in the language list. A language with a proposal waiting shows a "Proposal waiting" badge and a link to the curation queue, and its editor warns that saving replaces the proposal and offers **Use proposed text** to start from it. The overview carries the open proposals as `proposals`.

The language list's **Translate all** button replaces opening each language, switching Published on, pressing Suggest, and saving. After a confirmation dialog that names the languages, it runs every enabled language with no translation or a stale one that is not custom, as chosen by `selectTranslateAllLanguages`. Up-to-date, custom, and deleted translations are skipped. The `useTranslateAll` hook calls the same Suggest and save routes, one language at a time, saves each translation published with no review, and pushes a toast as each one lands. A suggestion the server refuses for an added address or external link is reported as a failed language and left for the admin to translate by hand. Before each language the hook reloads the overview and asks `selectTranslateAllLanguages` again, so a language someone translated, marked custom, or deleted since the run started is skipped rather than overwritten. That check cannot cover the minutes the suggestion itself takes, so the save also leaves `custom` out, and a curator who marks a translation custom in that window keeps the setting. Saving closes any open proposal for that language, as a manual save does. The run lives in the browser, so Stop, or leaving the editor, ends it after the language in progress has been saved. The type's admin list shows `TranslationStatusBadges` beside each item, fed by `getTranslationStatuses`, so how much is translated is visible where the content is managed. Each status carries `saved` (false for a language with only a proposal, shown blue), `proposalPending` (an inbox icon), and `custom` (a tick, and never amber). `/system/pages` is the reference for both.

The same list, covering every translatable item of every type with its status badges and this editor, is also on the **Content** tab of `/system/localization`, where an operator picks a type and narrows the list to one state for one language. The **Languages** tab there shows each language's content counts from `summarizeLanguages` beside its interface text counts. Owner pages keep their own **Translations** buttons: `/system/pages` for `core:page`, the blog admin for `blog:post`, and the **Page copy** tab of the Resource Markets admin page for `resource-markets:landing-copy` and `resource-markets:market-copy`.

## Quick Reference

| Surface | Value |
|---|---|
| Translations | `IContentService.translations()` → `IContentTranslationService`; state in `content_translations`, values in the type's own collection; settings in `content_translation_settings`; admin routes at `/api/admin/content` |
| Proposed translations | `proposeTranslation`, `getTranslationContext`; review state in `content_translation_proposals`; curation type `core:content-translation` (`content-translation-curation.ts`); AI tools `content-get-translation` and `content-propose-translation` (`content-ai-tools.ts`), registered at bootstrap under provider id `content` |
| Types | `@delphian/tronrelic-types` → `ITranslatableContentType`, `ITranslatableField`, `IContentTranslationService`, `ITranslationProposals`, `IContentTranslationProposal`, `IContentTranslationContext`, `createValueStoreProposals`; for the localization page's lists, `ITranslatableContentTypeSummary`, `IContentTranslationItemQuery`, `ContentTranslationFilter`, `IContentTranslationItem`, `IContentTranslationItemPage`, `IContentTranslationProgress`, `MAX_CONTENT_TRANSLATION_PAGE_SIZE` |
| Every translatable item | `listTranslatableTypes`, `listTranslationItems`, `summarizeLanguages`; shown on the Content and Languages tabs of `/system/localization` |
| Translatable types today | `core:page` (Pages module), `blog:post` (`trp-blog` plugin), and `resource-markets:landing-copy` and `resource-markets:market-copy` (`trp-resource-markets` plugin) |

## Further Reading

- [system-content.md](./system-content.md) — managed content itself: review, the two stored versions, the veto hooks that translation writes also fire, and the error codes
- [system-curation.md](./system-curation.md) — the curation queue a proposed translation waits in
- [Localization README](../../src/backend/modules/localization/README.md) — languages, per-route publishing, and the snapshot that translated URLs join
- [Pages README](../../src/backend/modules/pages/README.md#translations) — what the first translatable type supplies
