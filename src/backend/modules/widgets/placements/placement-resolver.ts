/**
 * @fileoverview SSR placement resolver.
 *
 * Joins matching placement records with their widget-type
 * descriptors and runs each type's `defaultDataFetcher` in parallel
 * with a 5-second timeout and a JSON-serialisability check. Returns
 * the `IWidgetData` shape the frontend `WidgetZone` component renders.
 * Failed widgets are dropped silently with an error log, and results
 * are sorted by zone then order.
 *
 * Resolution runs in two steps so the route cache can hold the part
 * that is the same for every visitor. `prepareRoute` runs the
 * placement query and every shared fetcher; its result is cached.
 * `completeRoute` runs the per-visitor fetchers for one request and
 * assembles the widget tree, and is never cached.
 *
 * The two steps share one 5-second budget per request. The per-visitor
 * fetchers run after the shared ones, and the frontend gives up on the
 * whole request after 6 seconds, so giving each step its own 5 seconds
 * would let one slow fetcher in each step cost the page every widget.
 * `completeRoute` therefore takes a deadline and limits each per-visitor
 * fetch to the time left before it.
 *
 * @module backend/modules/widgets/placements/placement-resolver
 */

import type {
    IPlacementService,
    ISystemLogService,
    IWidgetData,
    IWidgetPlacement,
    IWidgetTypeRegistry,
    IWidgetVisitor
} from '@/types';
import { DEFAULT_LANGUAGE } from '@/types';
import { runWidgetFetcher, WIDGET_FETCH_TIMEOUT_MS } from './run-widget-fetcher.js';

/** A placement whose shared fetcher succeeded, paired with its data. */
export interface IResolvedPlacement {
    placement: IWidgetPlacement;
    widget: IWidgetData;
}

/**
 * The part of a route's resolution that is the same for every visitor.
 * Cached per route by `WidgetRouteCache`.
 */
export interface IPreparedRoute {
    /** Placements of shared types whose fetchers returned data. */
    resolved: IResolvedPlacement[];
    /** Placements of per-visitor types, fetched again on every request. */
    perVisitor: IWidgetPlacement[];
    /** Placements the route query matched, for the debug log. */
    placementCount: number;
}

/**
 * Pure resolver. No singleton — `WidgetsModule.init()` constructs one
 * with the bootstrap-owned widget-type registry plus the
 * module-owned placement service, and the widgets service delegates to
 * it.
 */
export class PlacementResolver {
    constructor(
        private readonly placementService: IPlacementService,
        private readonly widgetTypeRegistry: IWidgetTypeRegistry,
        private readonly logger: ISystemLogService
    ) {}

    /**
     * Resolve every widget that should render at the given route,
     * with their SSR data already fetched.
     *
     * Runs `prepareRoute` and `completeRoute` back to back. Callers that
     * cache the prepared step, such as `WidgetsService`, call the two
     * separately.
     *
     * @param route - Request path resolved by the host.
     * @param params - Route params extracted by the host (e.g.
     *   `{ slug }` on `/[...slug]`). Forwarded to each widget
     *   type's data fetcher.
     * @param language - Language of the page, forwarded to each fetcher as
     *   `placement.language`. Defaults to English.
     * @param visitor - The request rendered for, given to per-visitor
     *   fetchers only.
     * @returns Top-level widget data ready for the frontend, in render
     *   order, with container children nested.
     */
    async resolveForRoute(
        route: string,
        params: Record<string, string> = {},
        language: string = DEFAULT_LANGUAGE,
        visitor?: IWidgetVisitor
    ): Promise<IWidgetData[]> {
        const deadline = Date.now() + WIDGET_FETCH_TIMEOUT_MS;
        const prepared = await this.prepareRoute(route, params, language);
        return this.completeRoute(prepared, route, params, language, visitor, deadline);
    }

    /**
     * Run the part of a route's resolution that does not depend on the
     * visitor: the placement query and every shared type's fetcher.
     *
     * Placements are joined to widget types in-memory and fetched in
     * parallel with a 5-second timeout per fetch; failed fetches are
     * dropped with an error log. Placements whose `typeId` is not
     * currently registered (e.g. plugin disabled) are silently skipped.
     * Per-visitor placements are set aside unfetched.
     *
     * @param route - Request path resolved by the host.
     * @param params - Route params forwarded to each fetcher.
     * @param language - Page language forwarded to each fetcher.
     * @returns The shared results and the per-visitor placements still to fetch.
     */
    async prepareRoute(
        route: string,
        params: Record<string, string> = {},
        language: string = DEFAULT_LANGUAGE
    ): Promise<IPreparedRoute> {
        const placements = await this.placementService.findByRoute(route);

        // A child whose container is not in the route result is an orphan
        // the tree assembly would drop anyway. Children are stored with
        // `routes: []` (forced by WidgetsService), so a route-scoped
        // container that is filtered out for this path still returns its
        // children here. Skip those before fetching so an unrelated page
        // never runs a hidden grouped widget's (possibly expensive or
        // route-sensitive) data fetcher only to discard the result.
        // Parents that ARE present but fail to resolve are still handled
        // by the orphan check in `assemble`.
        const presentIds = new Set(placements.map(p => p.id));
        const fetchable = placements.filter(p => !p.parentId || presentIds.has(p.parentId));

        const shared: IWidgetPlacement[] = [];
        const perVisitor: IWidgetPlacement[] = [];
        for (const placement of fetchable) {
            const type = this.widgetTypeRegistry.get(placement.typeId);
            if (!type) {
                // Common case: plugin disabled or type unregistered. The
                // row re-joins when the type registers again.
                continue;
            }
            if (type.perVisitor) {
                perVisitor.push(placement);
            } else {
                shared.push(placement);
            }
        }

        const resolved = await this.fetchAll(shared, route, params, language);
        return { resolved, perVisitor, placementCount: placements.length };
    }

    /**
     * Finish a prepared route for one request: run the per-visitor
     * fetchers with the visitor, then assemble the widget tree.
     *
     * Single-level grouping: a placement with a `parentId` is a child of
     * a `core:layout-group` container. Each child is nested under its
     * container's `IWidgetData.children` (sorted by the child's `order`)
     * and only top-level items are returned. A child whose container did
     * not resolve (disabled, route-filtered out, or failed) is dropped
     * as an orphan, mirroring the silent-skip of an unregistered type.
     *
     * @param prepared - The cached result of `prepareRoute`. Its widgets
     *   are modified, so pass a copy when the value is shared.
     * @param route - Request path, forwarded to per-visitor fetchers.
     * @param params - Route params, forwarded to per-visitor fetchers.
     * @param language - Page language, forwarded to per-visitor fetchers.
     * @param visitor - The request rendered for, or undefined when there
     *   is none, in which case per-visitor fetchers render for an unknown
     *   visitor.
     * @param deadline - Epoch milliseconds by which the request's widgets
     *   must be resolved, set before the shared step started. Each
     *   per-visitor fetch gets only the time left before it, so a slow
     *   shared step costs the per-visitor widgets rather than the whole
     *   bundle. Omitted, each fetch gets the full per-fetch limit.
     * @returns Top-level widget data in render order, children nested.
     */
    async completeRoute(
        prepared: IPreparedRoute,
        route: string,
        params: Record<string, string> = {},
        language: string = DEFAULT_LANGUAGE,
        visitor?: IWidgetVisitor,
        deadline?: number
    ): Promise<IWidgetData[]> {
        const timeoutMs = deadline === undefined ? WIDGET_FETCH_TIMEOUT_MS : deadline - Date.now();
        const visitorResolved = await this.fetchAll(prepared.perVisitor, route, params, language, visitor, timeoutMs);
        const resolved = [...prepared.resolved, ...visitorResolved];
        const { topLevel, orphanCount } = this.assemble(resolved);

        this.logger.debug(
            {
                route,
                placementCount: prepared.placementCount,
                successCount: resolved.length,
                perVisitorCount: prepared.perVisitor.length,
                topLevelCount: topLevel.length,
                orphanCount,
                failedCount: prepared.placementCount - resolved.length
            },
            'Resolved widgets for route'
        );

        return topLevel;
    }

    /**
     * Fetch a list of placements in parallel, keeping the ones that
     * returned data.
     *
     * @param placements - Placements whose types are registered.
     * @param route - Request path.
     * @param params - Route params for the fetchers.
     * @param language - Page language for the fetchers.
     * @param visitor - Passed on only to per-visitor types.
     * @param timeoutMs - The time limit for each fetch in the list.
     * @returns Each successful placement paired with its widget data.
     */
    private async fetchAll(
        placements: IWidgetPlacement[],
        route: string,
        params: Record<string, string>,
        language: string,
        visitor?: IWidgetVisitor,
        timeoutMs: number = WIDGET_FETCH_TIMEOUT_MS
    ): Promise<IResolvedPlacement[]> {
        const fetched = await Promise.all(
            placements.map(async placement => {
                const widget = await this.fetchOne(placement, route, params, language, visitor, timeoutMs);
                return widget ? { placement, widget } : null;
            })
        );
        return fetched.filter((entry): entry is IResolvedPlacement => entry !== null);
    }

    /**
     * Build the two-level widget tree from resolved placements and order
     * it for rendering.
     *
     * @param resolved - Every placement that returned data for this request.
     * @returns The top-level widgets with children attached, and how many
     *   children were dropped because their container did not resolve.
     */
    private assemble(resolved: IResolvedPlacement[]): { topLevel: IWidgetData[]; orphanCount: number } {
        const resolvedIds = new Set(resolved.map(r => r.placement.id));
        const childrenByParent = new Map<string, IWidgetData[]>();
        const topLevel: IWidgetData[] = [];
        let orphanCount = 0;

        for (const { placement, widget } of resolved) {
            const parentId = placement.parentId;
            if (parentId) {
                if (!resolvedIds.has(parentId)) {
                    orphanCount += 1;
                    continue;
                }
                const siblings = childrenByParent.get(parentId);
                if (siblings) {
                    siblings.push(widget);
                } else {
                    childrenByParent.set(parentId, [widget]);
                }
            } else {
                topLevel.push(widget);
            }
        }

        // Attach each container's children in their own `order`, then
        // order the top-level items by `(zone, order)`.
        for (const { placement, widget } of resolved) {
            if (placement.parentId) continue;
            const children = childrenByParent.get(placement.id);
            if (children) {
                children.sort((a, b) => a.order - b.order);
                widget.children = children;
            }
        }
        topLevel.sort((a, b) => {
            if (a.zone !== b.zone) return a.zone.localeCompare(b.zone);
            return a.order - b.order;
        });

        return { topLevel, orphanCount };
    }

    /**
     * Fetch a single placement's data with timeout + serialisability
     * guards. Returns `null` when the type is not registered, the
     * fetcher throws, the fetcher exceeds the timeout, or the
     * returned data is not JSON-serialisable.
     *
     * @param placement - The placement to render.
     * @param route - Request path.
     * @param params - Route params for the fetcher.
     * @param language - Page language for the fetcher.
     * @param visitor - Passed on only when the type is per-visitor.
     * @param timeoutMs - The time limit for this fetch.
     * @returns The widget data, or null when the placement is skipped.
     */
    private async fetchOne(
        placement: IWidgetPlacement,
        route: string,
        params: Record<string, string>,
        language: string,
        visitor: IWidgetVisitor | undefined,
        timeoutMs: number
    ): Promise<IWidgetData | null> {
        const type = this.widgetTypeRegistry.get(placement.typeId);
        if (!type) {
            // The type was disposed between preparing and completing the
            // route; skip it as an unregistered type.
            return null;
        }

        // Substitute an empty object when the placement carries no
        // overrides so fetchers can read keys unconditionally
        // without null-guards on every access.
        const placementContext = {
            id: placement.id,
            instanceConfig: placement.instanceConfig ?? {},
            language
        };
        const data = await runWidgetFetcher(
            type,
            route,
            params,
            placementContext,
            this.logger,
            { placementId: placement.id, pluginId: placement.pluginId },
            visitor,
            timeoutMs
        );
        if (data === null) return null;

        // Resolve owning plugin id from the registry — the authoritative
        // source — so operator placements (which omit `placement.pluginId`)
        // and non-namespaced type ids both surface the correct frontend
        // plugin context. Falls back to placement.pluginId only when the
        // type isn't registered to anyone, which shouldn't happen because
        // the type was just fetched from the registry above.
        const owner =
            this.widgetTypeRegistry.getOwnerPluginId(placement.typeId) ??
            placement.pluginId ??
            'unknown';

        return {
            id: placement.typeId,
            zone: placement.zoneId,
            pluginId: owner,
            order: placement.order,
            // Carry the placement's relative row width through to the
            // renderer so it can size this flex item; absent leaves it
            // auto-width as before.
            layoutWeight: placement.layoutWeight,
            // Which class of screen the item renders on; the renderer
            // hides it on the other with CSS.
            showOn: placement.showOn,
            title: placement.title,
            titleUrl: placement.titleUrl,
            titleSize: placement.titleSize,
            // The placement id tells two placements of one type apart on
            // the page; the renderer scopes the placement's CSS to it.
            placementId: placement.id,
            customCss: placement.customCss,
            data,
            // Forward the same instance config the fetcher received so
            // the frontend component can branch on it. Mirror the
            // empty-object default used for the fetcher context above.
            instanceConfig: placement.instanceConfig ?? {}
        };
    }
}
