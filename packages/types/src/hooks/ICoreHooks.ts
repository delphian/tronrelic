/**
 * @fileoverview Shape of the central `HOOKS` registry, exposed to plugins
 * through `IPluginHooks.HOOKS`.
 *
 * The runtime registry lives in `src/backend/hooks/registry.ts` (core). Each
 * descriptor minted there is an object reference tracked by the
 * `defineHook` known-descriptor set; the runtime `HookRegistry.register`
 * refuses any descriptor it did not see produced by that factory. Plugins
 * therefore cannot fabricate their own descriptors — they must reach the
 * exact runtime objects.
 *
 * Plugins live in workspaces that do not have a TypeScript path alias into
 * core, so importing `HOOKS` directly is not possible. Instead the plugin
 * facade carries a reference: `context.hooks.HOOKS.ssr.headFragments`
 * returns the same runtime descriptor that `src/backend/hooks/registry.ts`
 * minted, with this interface providing the compile-time shape.
 *
 * Adding a new seam therefore requires three coordinated edits: declare
 * the descriptor in `registry.ts`, extend this interface to mirror the
 * shape, and re-export the type through `packages/types/src/hooks/index.ts`.
 * The asymmetry is intentional — a seam is part of the platform contract,
 * not a private detail.
 *
 * @see {@link ../../../../src/backend/hooks/registry.ts} for the runtime
 *   registry that satisfies this interface.
 * @see {@link ../../../../docs/system/system-hooks.md} for archetypes and
 *   the full plugin-author flow.
 * @module types/hooks/ICoreHooks
 */

import type { HookDescriptor } from './HookDescriptor.js';
import type { ISsrHeadContext } from '../ssr/ISsrHeadContext.js';
import type { IHeadFragment } from '../ssr/IHeadFragment.js';
import type { IAiToolInvokeContext } from '../ai-tools/IAiToolHookContext.js';
import type { IToolInvocationRecord } from '../ai-tools/IToolInvocationRecord.js';
import type { IWalletLinkedContext } from './IWalletLinkedContext.js';
import type { IUserGroupDeletedContext } from './IUserGroupDeletedContext.js';
import type { ISyndicationDeliveredContext } from './ISyndicationDeliveredContext.js';
import type { IContentPublishedContext } from './IContentPublishedContext.js';
import type { IContentWriteContext } from './IContentWriteContext.js';
import type { ISitemapEntry, ISitemapHookContext } from './ISitemapEntry.js';
import type { IEnergyRentalQuote } from './IEnergyRentalQuote.js';
import type { IEnergyRentalQuoteContext } from './IEnergyRentalQuoteContext.js';

/**
 * SSR-phase declared seams. Mirrors the `HOOKS.ssr` object in core's
 * `registry.ts`. Every property here is a runtime descriptor; consumers
 * pass these references into `context.hooks.register(...)`.
 */
export interface ICoreSsrHooks {
    /**
     * Stamp attributes onto the rendered root `<html>` element. Handlers
     * receive the request context plus the current attribute map and
     * return the next map (conventionally by spreading the input then
     * overriding their own keys). Seeded with `{ lang: 'en' }`.
     */
    readonly htmlAttributes: HookDescriptor<
        ISsrHeadContext,
        Readonly<Record<string, string>>,
        'waterfall'
    >;

    /**
     * Contribute `<style>` / `<link>` / `<meta>` / `<script>` fragments to
     * the rendered `<head>`. Handlers receive the request context plus
     * the current fragment list and return the next list (conventionally
     * by concatenating their own contributions onto the input).
     */
    readonly headFragments: HookDescriptor<
        ISsrHeadContext,
        ReadonlyArray<IHeadFragment>,
        'waterfall'
    >;
}

/**
 * AI-tool-phase declared seams. Mirrors the `HOOKS.ai` object in core's
 * `registry.ts`. The AI tool governor invokes these around every governed
 * tool call, regardless of which AI provider plugin drove it.
 */
export interface ICoreAiHooks {
    /**
     * Series seam fired before a governed tool runs — after schema validation,
     * before execution. A handler throws `HookAbortError` to veto or hold the
     * call; the governor surfaces the abort to the model as a denial.
     */
    readonly toolInvoke: HookDescriptor<IAiToolInvokeContext, void, 'series'>;

    /**
     * Observer seam fired after a governed tool call completes, with the full
     * invocation record. For audit fan-out, alerting, and lethal-trifecta
     * watch — handlers cannot change the outcome.
     */
    readonly toolInvoked: HookDescriptor<IToolInvocationRecord, void, 'observer'>;
}

/**
 * REST-API-phase declared seams. Mirrors the `HOOKS.http` object in core's
 * `registry.ts`. These seams fire from inside an API request handler, so the
 * admin timeline groups them under the `http.api` track.
 */
export interface ICoreHttpHooks {
    /**
     * Observer seam fired after a user verifies (links) a TRON wallet on their
     * profile and the wallet is persisted. Lets feature modules react to the
     * new ownership — e.g. account-history enrolls the address into its backfill
     * program — without identity depending on them. Handlers cannot change the
     * link outcome; a failing handler never breaks the link.
     */
    readonly walletLinked: HookDescriptor<IWalletLinkedContext, void, 'observer'>;

    /**
     * Waterfall seam fired while `GET /api/sitemap-data` assembles the sitemap.
     * Handlers receive the generation context plus the entries accumulated so
     * far and return the next list (conventionally by concatenating their own
     * entries onto the input). Lets a plugin that owns many crawlable resources
     * — a blog's posts, a forum's threads — contribute per-resource URLs core
     * cannot enumerate without reaching into the plugin's private storage.
     */
    readonly sitemapEntries: HookDescriptor<ISitemapHookContext, ReadonlyArray<ISitemapEntry>, 'waterfall'>;

    /**
     * Observer seam fired after an admin deletes a user group and its members
     * have been removed from it. Group ids can be reused, so a component that
     * stored something against the group's id (grants, settings) removes it
     * here, or a later group created under the same id would inherit it.
     * Handlers cannot change the deletion outcome.
     */
    readonly groupDeleted: HookDescriptor<IUserGroupDeletedContext, void, 'observer'>;

    /**
     * Waterfall seam fired while the fees paid tool answers a check for a
     * wallet that burned TRX on energy. Handlers receive the energy and the
     * days it was used over, plus the quotes gathered so far, and return the
     * next list (conventionally by adding their own cheapest quote). Lets a
     * component that tracks energy rental prices say what renting would have
     * cost, which core cannot know. Seeded `[]`; with no handler the tool
     * shows the burn alone.
     */
    readonly energyRentalQuotes: HookDescriptor<IEnergyRentalQuoteContext, ReadonlyArray<IEnergyRentalQuote>, 'waterfall'>;
}

/**
 * Scheduler-phase declared seams. Mirrors the `HOOKS.scheduler` object in core's
 * `registry.ts`. These seams fire from inside a scheduler job tick, so the admin
 * timeline groups them under the `scheduler.tick` track.
 */
export interface ICoreSchedulerHooks {
    /**
     * Observer seam fired when the syndication relay successfully delivers a
     * publish leg to its sink — one firing per leg, inside the
     * `syndication:relay` tick. Carries the sink, the delivered descriptor, and
     * the provider content coordinates (`typeId` + `ref`) so a subscriber can
     * load the full underlying content by hand. A `refused` settle does not fire
     * this; handlers cannot change the outcome.
     */
    readonly legDelivered: HookDescriptor<ISyndicationDeliveredContext, void, 'observer'>;
}

/**
 * Content-lifecycle-phase declared seams. Mirrors the `HOOKS.content` object in
 * core's `registry.ts`. These seams fire from inside the curation decision
 * commit and the core content service's write path, so the admin timeline
 * groups them under the `content.lifecycle` track.
 */
export interface ICoreContentHooks {
    /**
     * Observer seam fired when an approved curation item is committed and its
     * canonical content is live — one firing per approved item. Carries the
     * owning `typeId`, the opaque `ref`, and the decision-time `descriptor` so a
     * subscriber can load the full record and react (announce it, index it) by
     * hand. Fires only after a successful approved-status `applyEdit` commit;
     * handlers cannot change the outcome.
     */
    readonly published: HookDescriptor<IContentPublishedContext, void, 'observer'>;

    /**
     * Series seam fired before the core content service creates a managed
     * content item. Throw `HookAbortError` to refuse the create; the service
     * reports it with the `vetoed` error code and the handler's message.
     */
    readonly beforeCreate: HookDescriptor<IContentWriteContext, void, 'series'>;

    /**
     * Series seam fired before the core content service changes a managed
     * content item. Throw `HookAbortError` to refuse the change.
     */
    readonly beforeUpdate: HookDescriptor<IContentWriteContext, void, 'series'>;

    /**
     * Series seam fired before the core content service soft-deletes a managed
     * content item. Throw `HookAbortError` to refuse the delete.
     */
    readonly beforeDelete: HookDescriptor<IContentWriteContext, void, 'series'>;

    /**
     * Series seam fired before the core content service restores a
     * soft-deleted managed content item. Throw `HookAbortError` to refuse it.
     */
    readonly beforeRestore: HookDescriptor<IContentWriteContext, void, 'series'>;
}

/**
 * Aggregate shape of every declared seam, grouped by pipeline phase.
 *
 * The remaining phases (`websocket`, `observer`) are declared as empty marker
 * objects so adding the first seam in those phases is a one-line interface
 * extension instead of a structural surprise for existing consumers.
 */
export interface ICoreHooks {
    readonly ssr: ICoreSsrHooks;
    readonly ai: ICoreAiHooks;
    readonly http: ICoreHttpHooks;
    readonly websocket: Readonly<Record<string, never>>;
    readonly scheduler: ICoreSchedulerHooks;
    readonly content: ICoreContentHooks;
    readonly observer: Readonly<Record<string, never>>;
}
