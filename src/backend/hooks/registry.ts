/**
 * @fileoverview Central declared-hook registry.
 *
 * This file is the single source of truth for every extension point the
 * core pipeline exposes to plugins. Adding a new hook requires editing
 * this file — there is no other sanctioned way to mint a descriptor,
 * because `defineHook` tracks the descriptor in a module-local set that
 * the runtime registry checks before accepting any registration.
 *
 * Style:
 *
 * - Group by phase (`ssr`, `http`, `websocket`, `scheduler`, `observer`).
 * - Use camelCase keys within a phase.
 * - Dotted ids follow `<phase>.<name>` exactly.
 * - Numeric `order` values use gaps of 10–100 so additions can slot
 *   between existing entries without renumbering.
 *
 * @see {@link ../../../docs/system/system-hooks.md} for the conceptual
 *   contract: archetypes, lifecycle window, isolation, abort semantics,
 *   and the `/system/hooks` admin introspection surface.
 * @module backend/hooks/registry
 */

import type { IHeadFragment, ISsrHeadContext, IAiToolInvokeContext, IToolInvocationRecord, IWalletLinkedContext, IUserGroupDeletedContext, ISyndicationDeliveredContext, IContentPublishedContext, IContentWriteContext, ISitemapEntry, ISitemapHookContext, IEnergyRentalQuote, IEnergyRentalQuoteContext } from '@/types';
import { defineHook } from './define-hook.js';

/**
 * Declared hooks, organized by pipeline phase. Core modules and call
 * sites import this object directly. Plugins reach the same runtime
 * descriptors through `context.hooks.HOOKS` (typed by `ICoreHooks` in
 * the types package) because plugin workspaces have no path alias into
 * `src/backend/hooks/` — the facade re-exposes this registry so the
 * descriptor identity passes `defineHook`'s known-set check.
 */
export const HOOKS = {
    ssr: {
        /**
         * Waterfall that aggregates attributes stamped on the root
         * `<html>` element of every SSR-rendered page. Handlers receive
         * the request context plus the current attribute map and return
         * the next map — conventionally by merging their own keys onto
         * the input.
         *
         * Seeded with `{ lang: 'en' }` by the SSR endpoint. Themes,
         * locale switchers, A/B markers, and analytics surface ids all
         * belong on this seam.
         *
         * Ordered before `ssr.headFragments` in the timeline because
         * the `<html>` tag's attributes appear first in the serialized
         * HTML output — operators reading the admin timeline see the
         * seams in the order their effects show up on the page.
         */
        htmlAttributes: defineHook<ISsrHeadContext, Readonly<Record<string, string>>, 'waterfall'>({
            id: 'ssr.htmlAttributes',
            kind: 'waterfall',
            phase: 'ssr.page',
            order: 100,
            description:
                'Stamp attributes onto the root <html> element. Handlers receive the request path, ' +
                'cookies, and query, and thread a string-keyed attribute map through the pipeline. ' +
                'Last writer wins per attribute key.'
        }),
        /**
         * Waterfall that aggregates contributions to the SSR-rendered
         * `<head>`. Handlers receive the request context plus the
         * current fragment list and return the next list — conventionally
         * by concatenating their own contributions onto the input.
         *
         * Seeded with an empty array by the SSR endpoint. Themes,
         * analytics beacons, structured-data emitters, and CSP nonce
         * injectors all belong on this seam.
         */
        headFragments: defineHook<ISsrHeadContext, ReadonlyArray<IHeadFragment>, 'waterfall'>({
            id: 'ssr.headFragments',
            kind: 'waterfall',
            phase: 'ssr.page',
            order: 200,
            description:
                'Contribute <style>, <link>, <meta>, or <script> elements to the rendered <head>. ' +
                'Handlers receive the request path, cookies, and query, and thread an array of head ' +
                'fragments through the pipeline.'
        })
    },
    ai: {
        /**
         * Series seam fired before a governed AI tool runs — after the
         * governor validates the model's input against the tool schema and
         * before it executes the handler. A handler throws `HookAbortError`
         * to veto or hold the call; the governor surfaces the abort to the
         * model as a denial. Lets a compliance or lethal-trifecta plugin
         * block a tool call without forking the AI provider plugin.
         */
        toolInvoke: defineHook<IAiToolInvokeContext, void, 'series'>({
            id: 'ai.toolInvoke',
            kind: 'series',
            phase: 'ai.tool',
            order: 100,
            description:
                'Inspect a governed AI tool invocation before it runs (after schema validation, before ' +
                'execution). Throw HookAbortError to veto or hold the call; the governor surfaces the abort ' +
                'to the model as a denial.'
        }),
        /**
         * Waterfall seam fired after a governed AI tool's handler returns and
         * before the governor wraps or screens the result — handlers receive the
         * invocation metadata plus the raw result threaded as the value, and
         * return the next value. A handler may ALTER the result (redact, reshape,
         * summarize) or throw `HookAbortError` to WITHHOLD it entirely, in which
         * case the governor replaces the body with a withheld marker the model
         * cannot read. Placed before the provenance wrap and untrusted-content
         * screen (order between `ai.toolInvoke` and `ai.toolInvoked`) so an altered
         * result is still labeled and screened; the raw result is already digested
         * into the audit record, so the trail reflects ground truth regardless.
         * A non-abort throw is isolated and leaves the value unchanged.
         */
        toolResult: defineHook<IAiToolInvokeContext, unknown, 'waterfall'>({
            id: 'ai.toolResult',
            kind: 'waterfall',
            phase: 'ai.tool',
            order: 150,
            description:
                'Alter or withhold a governed AI tool result after execution and before it is wrapped, ' +
                'screened, and returned to the model. Handlers thread the raw result value and return the ' +
                'next; throw HookAbortError to withhold the result from the model. For redaction, reshaping, ' +
                'or policy withholding — the raw result is still digested into the audit record.'
        }),
        /**
         * Observer seam fired after a governed AI tool call completes, with
         * the full invocation record. For audit fan-out, alerting, and
         * lethal-trifecta watch — handlers run in parallel and cannot change
         * the outcome.
         */
        toolInvoked: defineHook<IToolInvocationRecord, void, 'observer'>({
            id: 'ai.toolInvoked',
            kind: 'observer',
            phase: 'ai.tool',
            order: 200,
            description:
                'Fired after a governed AI tool call completes, with the full invocation record. For audit ' +
                'fan-out, alerting, and lethal-trifecta watch — handlers cannot change the outcome.'
        })
    },
    http: {
        /**
         * Observer fired after a registered user verifies (links) a TRON wallet
         * on their profile and the wallet is persisted. The seam exists so
         * feature modules can react to new verified ownership without identity
         * depending on them — the account-history module registers a `'core'`
         * handler here to enroll the address into its backfill program. Observer
         * semantics keep failures isolated: a reactor throwing never breaks the
         * link. Grouped under the `http.api` track because it fires inside the
         * `POST /api/user/wallets` request.
         */
        walletLinked: defineHook<IWalletLinkedContext, void, 'observer'>({
            id: 'http.walletLinked',
            kind: 'observer',
            phase: 'http.api',
            order: 100,
            description:
                'Fired after a user verifies (links) a TRON wallet on their profile and it is persisted. ' +
                'Carries the owner user id and the address. For feature modules that react to new verified ' +
                'ownership (e.g. account-history enrolling the address into its backfill) — handlers cannot ' +
                'change the link outcome.'
        }),
        /**
         * Waterfall that aggregates the sitemap URLs plugins and modules
         * contribute while the `GET /api/sitemap-data` endpoint assembles the
         * sitemap. Handlers receive the generation context plus the entries
         * accumulated so far and return the next list — conventionally by
         * concatenating their own entries onto the input. Seeded with an empty
         * array by the endpoint.
         *
         * This seam is the only way a page a plugin or module owns reaches the
         * sitemap. Core never names or guesses those pages, because they are
         * under the owning component's authority: a component declares its
         * landing page here, plus any per-resource URLs it publishes (a blog's
         * posts, the tools module's tool pages), and one that declares nothing
         * is left out. Grouped under the `http.api` track because it fires
         * inside the sitemap-data request.
         */
        sitemapEntries: defineHook<ISitemapHookContext, ReadonlyArray<ISitemapEntry>, 'waterfall'>({
            id: 'http.sitemapEntries',
            kind: 'waterfall',
            phase: 'http.api',
            order: 200,
            description:
                'Contribute sitemap URLs while GET /api/sitemap-data assembles the sitemap. Handlers thread ' +
                'an array of { path, lastModified?, changeFrequency?, priority? } entries; core absolutizes ' +
                'each root-relative path against the runtime site origin. The only source of URLs a plugin ' +
                'or module owns: each declares its landing page and any per-resource pages (blog posts, ' +
                'tool pages) here, because core never guesses those URLs.'
        }),
        /**
         * Observer fired after an admin deletes a user group, once its members
         * have been removed from it and the definition is gone. Group ids are
         * reusable slugs, so anything another component stored against the id
         * would otherwise apply to a later group created under the same id
         * without being approved again. The MCP module registers a `'core'`
         * handler here to remove the group's tool grants and settings. Observer
         * semantics keep a reactor's failure from failing the deletion. Grouped
         * under the `http.api` track because it fires inside the
         * `DELETE /api/admin/users/groups/:id` request.
         */
        groupDeleted: defineHook<IUserGroupDeletedContext, void, 'observer'>({
            id: 'http.groupDeleted',
            kind: 'observer',
            phase: 'http.api',
            order: 300,
            description:
                'Fired after an admin deletes a user group and its members are removed from it. Carries the ' +
                'group id. Group ids can be reused, so components that stored grants or settings against the ' +
                'id remove them here (e.g. the MCP module) — handlers cannot change the deletion outcome.'
        }),

        /**
         * Waterfall that gathers what renting an amount of energy would have
         * cost. The tools module's fees paid check fires it for a wallet that
         * burned TRX on energy, inside `POST /api/tools/fees-paid/check`, and
         * compares the cheapest quote with the burn.
         *
         * Core holds no rental prices; a component that tracks energy rental
         * providers does. A waterfall rather than a bail, because more than
         * one component may track providers and core wants the cheapest
         * quote across all of them, not the first answer. Each handler adds
         * the cheapest quote it knows and returns the list.
         *
         * Seeded with `[]`. A quote names pages on this site only, so core
         * never renders a provider's own link. With no handler, or when every
         * handler throws, the list stays empty and the check reports the burn
         * without a comparison.
         */
        energyRentalQuotes: defineHook<IEnergyRentalQuoteContext, ReadonlyArray<IEnergyRentalQuote>, 'waterfall'>({
            id: 'http.energyRentalQuotes',
            kind: 'waterfall',
            phase: 'http.api',
            order: 400,
            description:
                'Fired while the fees paid tool answers a check for a wallet that burned TRX on energy. Carries ' +
                'the burned energy and the days it was used over, and threads a list of rental quotes seeded []. ' +
                'A component that tracks energy rental prices adds its cheapest quote; core compares the cheapest ' +
                'one with the burn. With no handler the tool shows the burn alone.'
        })
    },
    websocket: {} as Record<string, never>,
    scheduler: {
        /**
         * Observer fired when the syndication relay successfully delivers a
         * publish leg to its sink — one firing per leg, inside the
         * `syndication:relay` tick that won the claim. Carries the sink id and
         * label, the delivered content descriptor (the decision-time snapshot
         * frozen into the outbox row), and the provider content coordinates
         * (`typeId` + `ref`) so a subscriber can load the full underlying record
         * by hand. A `refused` settle is a settled "will not" and does NOT fire
         * this — only a genuine delivery does. Observer semantics keep a
         * reactor's failure isolated: it can never change or undo the delivery.
         */
        legDelivered: defineHook<ISyndicationDeliveredContext, void, 'observer'>({
            id: 'scheduler.legDelivered',
            kind: 'observer',
            phase: 'scheduler.tick',
            order: 100,
            description:
                'Fired when the syndication relay successfully delivers a publish leg to its sink. Carries ' +
                'the sink, the delivered descriptor, and the provider content coordinates (typeId + ref) so ' +
                'a subscriber can load the full content. For delivery audit, metrics, and downstream fan-out ' +
                '— handlers cannot change the outcome.'
        })
    },
    content: {
        /**
         * Observer fired when an approved curation item's decision is committed
         * and its canonical content is live — one firing per approved item, from
         * inside curation's decision commit. Carries the owning `typeId`, the
         * opaque `ref`, and the decision-time `descriptor` so a subscriber can
         * load the full record and react (announce it, index it, warm a cache)
         * without curation depending on them. Fires only after the approved-status
         * `applyEdit` commit succeeds — never for a rejected decision, never when
         * the commit throws. Observer semantics keep a reactor's failure isolated:
         * it can never change or undo the publish.
         */
        published: defineHook<IContentPublishedContext, void, 'observer'>({
            id: 'content.published',
            kind: 'observer',
            phase: 'content.lifecycle',
            order: 100,
            description:
                'Fired when an approved curation item is committed and its canonical content is live. Carries ' +
                'the owning typeId, the opaque ref, and the decision-time descriptor so a subscriber can load ' +
                'the full record and react. Fires only after a successful approved-status applyEdit commit — ' +
                'handlers cannot change the outcome.'
        }),
        /**
         * Series seam fired by the core content service before it creates a
         * managed content item — after it issues the id, before it writes the
         * core row or calls the content author. A handler throws
         * `HookAbortError` to refuse the create; the service reports that to
         * its caller with the `vetoed` error code. Lets any module or plugin
         * enforce a rule over all managed content without the author knowing.
         */
        beforeCreate: defineHook<IContentWriteContext, void, 'series'>({
            id: 'content.beforeCreate',
            kind: 'series',
            phase: 'content.lifecycle',
            order: 20,
            description:
                'Inspect a managed content item before the core content service creates it. Carries the type, the ' +
                'new id, the actor, and the creation input. Throw HookAbortError to refuse the create.'
        }),
        /**
         * Series seam fired by the core content service before it changes a
         * managed content item, or saves one of its translations (with
         * `language` set). A handler throws `HookAbortError` to refuse the
         * change; nothing is written.
         */
        beforeUpdate: defineHook<IContentWriteContext, void, 'series'>({
            id: 'content.beforeUpdate',
            kind: 'series',
            phase: 'content.lifecycle',
            order: 30,
            description:
                'Inspect a change to a managed content item, or a save of one of its translations, before the core ' +
                'content service applies it. Carries the type, the id, the actor, the change input, and the ' +
                'language for a translation. Throw HookAbortError to refuse the change.'
        }),
        /**
         * Series seam fired by the core content service before it soft-deletes
         * a managed content item or, with `language` set, one of its
         * translations. A handler throws `HookAbortError` to refuse the delete.
         */
        beforeDelete: defineHook<IContentWriteContext, void, 'series'>({
            id: 'content.beforeDelete',
            kind: 'series',
            phase: 'content.lifecycle',
            order: 40,
            description:
                'Inspect a managed content item, or one of its translations, before the core content service ' +
                'soft-deletes it. Carries the type, the id, the actor, and the language for a translation. Throw ' +
                'HookAbortError to refuse the delete.'
        }),
        /**
         * Series seam fired by the core content service before it restores a
         * soft-deleted managed content item or, with `language` set, one of its
         * translations. A handler throws `HookAbortError` to keep it deleted.
         */
        beforeRestore: defineHook<IContentWriteContext, void, 'series'>({
            id: 'content.beforeRestore',
            kind: 'series',
            phase: 'content.lifecycle',
            order: 50,
            description:
                'Inspect a soft-deleted managed content item, or one of its translations, before the core content ' +
                'service restores it. Carries the type, the id, the actor, and the language for a translation. ' +
                'Throw HookAbortError to keep it deleted.'
        })
    },
    observer: {} as Record<string, never>
} as const;

/**
 * Type alias re-exported for ergonomic imports at core call sites.
 */
export type Hooks = typeof HOOKS;
