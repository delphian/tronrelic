/**
 * @fileoverview Unified widget service interface.
 *
 * `IWidgetsService` is the single public surface for the widget
 * subsystem. It is registered as `'widgets'` on the service registry
 * during `WidgetsModule.run()`; every consumer — plugins, core
 * modules, admin controllers, the SSR router — reaches widget
 * functionality through this interface.
 *
 * Identity is trust-based: every registration call requires an
 * `ownerId` argument (a plugin manifest id, or the literal `'core'`
 * for core registrations). The service does not inspect the caller —
 * trust boundaries are enforced at import time and at the plugin
 * loader, the same way every other service on the registry behaves.
 *
 * @module types/widget/IWidgetsService
 */

import type { JSONSchema7 } from 'json-schema';
import type { WidgetDataFetcher } from '../widget-types/IWidgetType.js';
import type { IWidgetVisitor } from '../widget-types/IWidgetVisitor.js';
import type { IZoneSnapshot } from '../widget-zones/IZoneRegistry.js';
import type { IZoneLayoutConfig } from '../widget-zones/IZoneLayoutConfig.js';
import type { IWidgetTypeSnapshot } from '../widget-types/IWidgetTypeRegistry.js';
import type { ZoneHost, ZoneLayout } from '../widget-zones/IZoneDescriptor.js';
import type {
    IWidgetPlacement,
    IPlacementInput
} from '../widget-placements/IWidgetPlacement.js';
import type {
    IPlacementListFilter,
    IPlacementPatch
} from '../widget-placements/IPlacementService.js';
import type { IWidgetData } from './IWidgetData.js';
import type { IWidgetEmbedContext } from './IWidgetEmbedContext.js';

/**
 * Disposer returned by a `register*` call. Invoking it removes that
 * specific registration — use it when a caller needs manual,
 * fine-grained cleanup. For bulk teardown of every type, zone, and
 * placement an owner registered, call
 * `unregisterAllForOwner(ownerId)`; the registries dispose by
 * ownerId, so there is no disposer ledger to maintain. The plugin
 * lifecycle calls `unregisterAllForOwner` on disable.
 */
export type WidgetsRegistrationDisposer = () => void;

/**
 * Input to `registerType`. Plain options object — the service mints
 * the internal descriptor.
 */
export interface IRegisterWidgetTypeInput {
    /** Globally unique id — convention: `<owner-id>:<widget-name>`. */
    id: string;
    /** Human label rendered in the admin picker and as a fallback heading. */
    label: string;
    /** Sentence-length description rendered in the admin picker. */
    description: string;
    /** Optional admin grouping label. */
    category?: string;
    /**
     * Called at SSR time with the request route and params. Must
     * return JSON-serialisable data quickly — a 5-second per-fetcher
     * timeout is enforced. On throw, timeout, or non-serialisable
     * result the widget is logged and silently omitted from the
     * rendered output; it is not replaced with an empty-data
     * placeholder.
     */
    defaultDataFetcher: WidgetDataFetcher;
    /**
     * Optional JSON Schema Draft 7 describing the operator-editable
     * `instanceConfig` this widget type accepts. When present, the
     * placement admin API validates `instanceConfig` on create/patch
     * and rejects invalid bodies with a structured 400 listing per-
     * field errors. Plugin authors may declare a flat schema (string,
     * number, boolean, or enum top-level properties) for the cleanest
     * admin-UX path.
     */
    configSchema?: JSONSchema7;
    /**
     * Whether authors may embed this widget inside a page or post body with
     * a ` ```widget ` block. Defaults to true. Set it false for site chrome,
     * such as navigation or a sign-in button, and for any type that injects
     * markup taken from its settings, because page authors include AI tools
     * and other non-curators whose drafts only a curator reviews. A
     * per-visitor type cannot be embedded; registering one with
     * `embeddable: true` throws.
     */
    embeddable?: boolean;
    /**
     * Set true when the fetcher's data depends on who is visiting, such as
     * whether a referral link may be shown in the visitor's country. The
     * type is then resolved on every request instead of from the shared
     * route cache, and its fetcher receives the visitor's request headers
     * as its fourth argument. Defaults to false. Costs one fetcher run per
     * page render, so keep the fetcher cheap.
     */
    perVisitor?: boolean;
}

/**
 * Input to `registerZone`. Plain options object — the service mints
 * the internal descriptor.
 */
export interface IRegisterZoneInput {
    /** Globally unique id — convention: `<owner-id>:<zone-name>`. */
    id: string;
    /** Human label rendered in the admin picker. */
    label: string;
    /** Sentence-length description rendered in the admin picker. */
    description: string;
    /** Host classification — drives admin grouping. */
    host: ZoneHost;
    /** Layout hint for the zone container. Defaults to `'vertical'`. */
    layout?: ZoneLayout;
    /**
     * Display order of this zone within its host track in the
     * `/system/widgets` placement editor. Lower sorts first; omit to
     * sort after explicitly-ordered zones by id. Orders the zones in the
     * editor, not the placements within a zone.
     */
    order?: number;
}

/**
 * Input to `registerWidget` — the common convenience that registers a
 * widget type and creates its default plugin-source placement in one
 * call. Extends `IRegisterWidgetTypeInput` with the default placement
 * parameters operators may later override.
 */
export interface IRegisterWidgetInput extends IRegisterWidgetTypeInput {
    /** Zone the default placement targets. */
    defaultZoneId: string;
    /** Default route filter — empty array matches every route. */
    defaultRoutes: string[];
    /** Default render order — lower renders first. Defaults to `100`. */
    defaultOrder?: number;
    /** Optional default heading override. */
    defaultTitle?: string;
    /** Optional default per-instance config. */
    defaultInstanceConfig?: Record<string, unknown>;
}

/**
 * Unified widget service published on the service registry as
 * `'widgets'`. The single public entry point for every widget
 * operation in the system.
 */
export interface IWidgetsService {
    // ------------------------------------------------------------
    // Discovery
    // ------------------------------------------------------------

    /**
     * Snapshot of every registered zone, grouped by host. Each zone
     * record carries its effective `layoutConfig` — the operator's
     * persisted flexbox override merged over the descriptor default — so
     * the SSR router and the admin editor read layout from the same
     * snapshot they already consume for zone discovery.
     */
    listZones(): IZoneSnapshot;

    /** Snapshot of every registered widget type, grouped by owning plugin. */
    listTypes(): IWidgetTypeSnapshot;

    /** True when a zone with the given id is registered. */
    hasZone(zoneId: string): boolean;

    /** True when a widget type with the given id is registered. */
    hasType(typeId: string): boolean;

    /**
     * Retrieve the JSON Schema declared by a widget type for its
     * per-placement `instanceConfig`, or `undefined` when the type is
     * unregistered or declares no schema.
     *
     * Used by the placement admin API to validate operator-supplied
     * `instanceConfig` against the type's contract on every write
     * (create / patch). Returning a clone is *not* required because
     * the descriptor is frozen at mint time and `JSONSchema7` values
     * are read-only by convention.
     *
     * @param typeId - Widget-type id to look up.
     * @returns Declared schema, or `undefined`.
     */
    getTypeConfigSchema(typeId: string): JSONSchema7 | undefined;

    /**
     * Resolve the widgets to render for a given route. Queries the
     * enabled placement set, runs each matching type's data fetcher in
     * parallel under a 5-second timeout, and returns the bundle sorted
     * by zone then order. Failures within a fetcher are logged and the
     * widget is omitted from the response — they never throw out.
     *
     * Results are cached per route and params for a few seconds, and the
     * cache is cleared by every placement or registration write, so
     * fetcher data (not placement changes) may be up to that old. Each
     * call returns its own copy. Ordinary fetchers receive no visitor, so
     * their cached data is the same for everyone. Fetchers of types
     * registered with `perVisitor: true` run on every call instead, with
     * `visitor` as their fourth argument.
     *
     * The SSR entry point used by `/api/widgets`.
     *
     * @param route - Request path the widgets are resolved for.
     * @param params - Route params forwarded to each data fetcher.
     * @param language - Language of the page being rendered, forwarded to
     *   each fetcher as `placement.language` and part of the cache key.
     *   Defaults to English.
     * @param visitor - The request the widgets are rendered for, given to
     *   per-visitor fetchers only. Omit it when there is no request; those
     *   fetchers then render for an unknown visitor.
     */
    fetchWidgetsForRoute(
        route: string,
        params?: Record<string, string>,
        language?: string,
        visitor?: IWidgetVisitor
    ): Promise<IWidgetData[]>;

    /**
     * Fetch the data for every widget embedded in a rendered page or post
     * body. The content endpoint that serves the body calls this on each
     * request, so the widget data is current while the stored HTML holds
     * only the placeholders.
     *
     * Reads the placeholders with `splitWidgetEmbeds`, and returns one entry
     * per placeholder in the same order. An entry is null when its type is
     * not registered, is not embeddable, its settings fail the type's
     * schema, its fetcher fails or times out, or the body holds more embeds
     * than the per-body limit. A null entry renders nothing. Never throws.
     *
     * @param html - Sanitized HTML from the shared markdown renderer.
     * @param context - The page the body is shown on, passed to each fetcher.
     * @returns One result per placeholder, in document order.
     */
    resolveEmbeds(html: string, context: IWidgetEmbedContext): Promise<Array<IWidgetData | null>>;

    // ------------------------------------------------------------
    // Registration (write — identity-bearing)
    // ------------------------------------------------------------

    /**
     * Register a widget type owned by `ownerId`. Returns a disposer
     * that removes the registration; the disposer is also implicit in
     * `unregisterAllForOwner`. No placement is created — use
     * {@link registerWidget} when you want both.
     *
     * @param input - Type descriptor parameters.
     * @param ownerId - Plugin manifest id, or `'core'` for core types.
     * @throws Error if the type id is already owned by a different owner.
     */
    registerType(
        input: IRegisterWidgetTypeInput,
        ownerId: string
    ): WidgetsRegistrationDisposer;

    /**
     * Register a zone owned by `ownerId`. Returns a disposer.
     *
     * @param input - Zone descriptor parameters.
     * @param ownerId - Plugin manifest id, or `'core'` for core zones.
     * @throws Error if the zone id is already owned by a different owner.
     */
    registerZone(
        input: IRegisterZoneInput,
        ownerId: string
    ): WidgetsRegistrationDisposer;

    /**
     * Register a widget type and create its default plugin-source
     * placement, switched on, if that placement does not exist yet.
     * Prefer {@link registerType} for a new widget, which lets the
     * operator decide where it appears instead of putting it on a page.
     *
     * Re-callable: subsequent calls with the same `(ownerId, id)` leave
     * the existing placement row exactly as the operator last saved it,
     * `enabled` included, so a placement switched off stays off across
     * restarts and plugin disable/enable cycles.
     *
     * The original default parameters are cached so
     * `restorePluginDefaults` can revert operator changes later.
     *
     * @param input - Type descriptor parameters plus default placement.
     * @param ownerId - Plugin manifest id. Must not be `'core'` — only
     *   plugins create plugin-source placements.
     */
    registerWidget(
        input: IRegisterWidgetInput,
        ownerId: string
    ): Promise<void>;

    /**
     * Tear down everything `ownerId` registered: dispose every owned
     * type and every owned zone. Placement rows are not modified; with
     * their type gone they stop rendering, and they render again,
     * switched on or off as the operator left them, when the plugin is
     * next enabled. Called by the plugin lifecycle on disable and
     * uninstall.
     *
     * Safe to call with `ownerId === 'core'` — core registrations are
     * never disposed, the call is a no-op.
     */
    unregisterAllForOwner(ownerId: string): Promise<void>;

    // ------------------------------------------------------------
    // Zone layout (operator surface)
    // ------------------------------------------------------------

    /**
     * Persist an operator's flexbox layout override for a zone and return
     * the stored config. The override survives restarts and is merged
     * into {@link listZones} as the zone's effective `layoutConfig`. The
     * zone must be registered.
     *
     * @param zoneId - Target zone id.
     * @param config - Full flexbox layout to persist for the zone.
     * @throws Error when `zoneId` is not a registered zone.
     */
    setZoneLayout(zoneId: string, config: IZoneLayoutConfig): Promise<IZoneLayoutConfig>;

    // ------------------------------------------------------------
    // Placement CRUD (operator surface)
    // ------------------------------------------------------------

    /**
     * List placements with optional filter. Used by the admin UI and
     * any consumer auditing placement state.
     */
    listPlacements(
        filter?: IPlacementListFilter
    ): Promise<ReadonlyArray<IWidgetPlacement>>;

    /** Find a single placement by id, or `null` if absent. */
    findPlacementById(id: string): Promise<IWidgetPlacement | null>;

    /**
     * Create a new operator-source placement. Plugin-source rows are
     * only created through {@link registerWidget}.
     *
     * @throws Error if `typeId` or `zoneId` does not match a registered
     *   type/zone.
     */
    createPlacement(input: IPlacementInput): Promise<IWidgetPlacement>;

    /**
     * Update operator-editable fields of any placement (plugin-source
     * or operator-source). Returns `null` when no row matches.
     *
     * @throws Error if patch references an unknown `zoneId`.
     */
    updatePlacement(
        id: string,
        patch: IPlacementPatch
    ): Promise<IWidgetPlacement | null>;

    /**
     * Permanently delete a placement. Plugin-source rows are refused —
     * update `{enabled: false}` to remove a plugin row from display,
     * which stays in effect across restarts.
     *
     * @returns True when a row was deleted, false otherwise.
     * @throws Error when the target is a plugin-source row.
     */
    deletePlacement(id: string): Promise<boolean>;

    /**
     * Reset a plugin-source placement to the original arguments the
     * plugin passed to `registerWidget`. Re-enables the row and clears
     * operator overrides on `zoneId`, `routes`, `order`, `title`.
     * `instanceConfig` is operator state and is preserved.
     *
     * @throws Error when the placement is not plugin-source, or when
     *   the plugin's defaults are not cached in this process (re-enable
     *   the plugin to repopulate).
     */
    restorePluginDefaults(id: string): Promise<IWidgetPlacement | null>;
}
