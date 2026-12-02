/**
 * @fileoverview Widget module — IModule implementation.
 *
 * Owns every concern of the widget subsystem: the zone registry, the
 * widget-type registry, the placement service (MongoDB), and the SSR
 * placement resolver. None of those are exposed outside the module;
 * the single public surface is `IWidgetsService`, registered on the
 * service registry as `'widgets'` during `run()`.
 *
 * Consumers — plugins, core modules, admin controllers, the SSR
 * router — reach widget functionality exclusively through
 * `context.services.get<IWidgetsService>('widgets')`.
 *
 * Mutations to placements broadcast a `widgets:placements-update`
 * refetch signal over WebSocket so connected clients pick up changes
 * without a hard reload. The broadcast callback is wired here so the
 * placement service has no direct dependency on `WebSocketService`.
 *
 * @module backend/modules/widgets/WidgetsModule
 */

import type { Express, Router } from 'express';
import type {
    IModule,
    IModuleMetadata,
    IDatabaseService,
    IMenuService,
    ISystemLogService,
    ISystemConfigService,
    IServiceRegistry
} from '@/types';
import { logger } from '../../lib/logger.js';
import { requireAdmin } from '../../api/middleware/admin-auth.js';
import { createAdminRateLimiter } from '../../api/middleware/rate-limit.js';
import { ZonesController } from './api/zones.controller.js';
import { createZonesAdminRouter } from './api/zones.routes.js';
import { ScopedCssValidator } from './css/ScopedCssValidator.js';
import { PlacementsController } from './api/placements.controller.js';
import { createPlacementsAdminRouter } from './api/placements.routes.js';
import { WidgetTypesController } from './api/widget-types.controller.js';
import { createWidgetTypesAdminRouter } from './api/widget-types.routes.js';
import { PlacementService } from './placements/placement.service.js';
import { PlacementResolver, type IPreparedRoute } from './placements/placement-resolver.js';
import { WidgetRouteCache } from './placements/WidgetRouteCache.js';
import { ZoneRegistry } from './zones/zone-registry.js';
import { ZoneLayoutService } from './zones/zone-layout.service.js';
import { WidgetTypeRegistry } from './widget-types/widget-type-registry.js';
import { InstanceConfigValidator } from './widget-types/instance-config-validator.js';
import { EmbedResolver } from './embeds/embed-resolver.js';
import { WidgetsService } from './widgets.service.js';
import { CORE_ZONE_DESCRIPTORS } from './zones/descriptors.js';
import { buildCoreWidgetTypeDescriptors } from './widget-types/core-widget-types.js';
import { WebSocketService } from '../../services/websocket.service.js';
import { MAIN_SYSTEM_CONTAINER_ID } from '../menu/index.js';

/**
 * Dedicated menu namespace for the `/system/widgets` in-page tab row. Kept
 * out of `main` so the tabs never appear in the global navigation; only the
 * page's own `MenuNavClient` reads this namespace (menu module's Submenu
 * Pattern). The frontend shell repeats the literal because it cannot import
 * backend code.
 */
export const WIDGETS_SUBMENU_NAMESPACE = 'widgets';

/**
 * The in-page tab row, declared as menu nodes rather than a hand-rolled
 * button array so it inherits per-user gating, ordering, and live
 * `menu:update` refresh, and so a plugin can contribute a tab later. Each
 * `url` carries a `?tab=` value the client reads to pick the active panel.
 *
 * Database is the obligation any component that owns a collection carries:
 * this module owns `module_widgets_placements` and
 * `module_widgets_zone_layouts`, and an operator diagnosing a placement
 * should not have to leave for `/system/database` and pick this module's
 * rows back out of the whole deployment's inventory.
 *
 * Logs is the obligation every component with an admin page carries. A
 * widget data fetcher that failed or timed out is logged under
 * `tronrelic:widgets`, along with custom CSS that failed to parse and failed
 * placement writes, and those entries explain a widget missing from a page
 * better than the placement row does.
 */
const SUBMENU_TABS: ReadonlyArray<{ label: string; tab: string; icon: string; order: number }> = [
    { label: 'Placements', tab: 'placements', icon: 'LayoutGrid', order: 0 },
    { label: 'Database', tab: 'database', icon: 'Database', order: 1 },
    { label: 'Logs', tab: 'logs', icon: 'ScrollText', order: 2 }
];

/**
 * Dependencies required by the widgets module.
 *
 * The internal registries (`ZoneRegistry`, `WidgetTypeRegistry`) are
 * constructed inside `init()` — bootstrap no longer pre-creates them.
 * `serviceRegistry` is the publication channel for the unified
 * `'widgets'` service; `database` backs the placement collection;
 * `menuService` seeds the admin menu entry; `app` mounts the admin
 * routers.
 */
export interface IWidgetsModuleDependencies {
    /** Shared process-wide service registry where `'widgets'` is published. */
    serviceRegistry: IServiceRegistry;
    /** Database service for placement persistence. */
    database: IDatabaseService;
    /** Menu service for seeding the admin menu entry. */
    menuService: IMenuService;
    /** Express app for admin route mounting. */
    app: Express;
    /**
     * System configuration, read by the `core:auth-button` widget for the
     * sign-in button image an administrator chose on `/system/system`.
     */
    systemConfig: ISystemConfigService;
}

/**
 * Widgets module class.
 *
 * Lifecycle:
 * - `init()` — instantiate internal registries, configure the
 *   `PlacementService` singleton, build the resolver, configure the
 *   `WidgetsService` singleton, wire admin controllers, wire the
 *   placement broadcast callback.
 * - `run()` — publish `'widgets'` on the service registry, register
 *   the core zone catalog through it, mount the admin routers, seed
 *   the System menu entry.
 */
export class WidgetsModule implements IModule<IWidgetsModuleDependencies> {
    readonly metadata: IModuleMetadata = {
        id: 'widgets',
        name: 'Widgets',
        version: '3.0.0',
        description: 'Unified IWidgetsService — zones, widget types, placements, and SSR resolution behind a single registry-published service.'
    };

    private serviceRegistry!: IServiceRegistry;
    private database!: IDatabaseService;
    private menuService!: IMenuService;
    private app!: Express;
    private systemConfig!: ISystemConfigService;
    private zoneRegistry!: ZoneRegistry;
    private zoneLayoutService!: ZoneLayoutService;
    private widgetTypeRegistry!: WidgetTypeRegistry;
    private placementService!: PlacementService;
    private placementResolver!: PlacementResolver;
    private routeCache!: WidgetRouteCache<IPreparedRoute>;
    private widgetsService!: WidgetsService;
    private zonesController!: ZonesController;
    private placementsController!: PlacementsController;
    private widgetTypesController!: WidgetTypesController;

    private readonly logger: ISystemLogService = logger.child({ module: 'widgets' });

    /**
     * Initialise the module.
     *
     * Builds the four internal collaborators, wires the placement
     * broadcast callback, and constructs the unified `WidgetsService`
     * via its singleton `setDependencies` setter. The service is not
     * yet on the registry — that happens in `run()` so peer modules
     * that depend on widgets at boot do so through the registry,
     * preserving service-registry discipline.
     */
    async init(dependencies: IWidgetsModuleDependencies): Promise<void> {
        this.logger.info('Initializing widgets module...');

        if (!dependencies.serviceRegistry) {
            throw new Error('WidgetsModule requires serviceRegistry dependency');
        }
        if (!dependencies.database) {
            throw new Error('WidgetsModule requires database dependency');
        }
        if (!dependencies.menuService) {
            throw new Error('WidgetsModule requires menuService dependency');
        }
        if (!dependencies.app) {
            throw new Error('WidgetsModule requires app dependency');
        }
        if (!dependencies.systemConfig) {
            throw new Error('WidgetsModule requires systemConfig dependency');
        }

        this.serviceRegistry = dependencies.serviceRegistry;
        this.database = dependencies.database;
        this.menuService = dependencies.menuService;
        this.app = dependencies.app;
        this.systemConfig = dependencies.systemConfig;

        // Internal registries — runtime-only, rebuilt from registrations
        // every process start. The new model gives them no public
        // exposure; only `WidgetsService` reaches them.
        this.zoneRegistry = new ZoneRegistry(this.logger);
        this.widgetTypeRegistry = new WidgetTypeRegistry(this.logger);

        // Placement service is singleton-backed — `setDependencies`
        // resolves to a no-op on hot-reload. Resolver is plain.
        PlacementService.setDependencies(this.database, this.logger);
        this.placementService = PlacementService.getInstance();
        this.placementResolver = new PlacementResolver(
            this.placementService,
            this.widgetTypeRegistry,
            this.logger
        );

        // Wire the broadcast callback that fires after every placement
        // mutation. `WebSocketService` is initialised earlier in
        // bootstrap; when WebSockets are disabled the service is a
        // no-op so placement writes still execute cleanly.
        this.placementService.setBroadcast((event, payload) => {
            const wsService = WebSocketService.getInstance();
            wsService.emit({
                event: 'widgets:placements-update',
                payload: {
                    event,
                    placementId: payload.id,
                    zoneId: payload.zoneId,
                    timestamp: new Date().toISOString()
                }
            });
        });

        // Zone-layout store: owns operator flexbox overrides per zone.
        // Load warms the in-memory cache (and creates the unique index on
        // first boot) so `WidgetsService.listZones()` can merge layout
        // synchronously. Reuses the existing `widgets:placements-update`
        // refetch signal so connected admin clients re-pull zones — no new
        // WebSocket event is introduced.
        ZoneLayoutService.setDependencies(this.database, this.logger);
        this.zoneLayoutService = ZoneLayoutService.getInstance();
        await this.zoneLayoutService.load();
        this.zoneLayoutService.setBroadcast((zoneId) => {
            const wsService = WebSocketService.getInstance();
            wsService.emit({
                event: 'widgets:placements-update',
                payload: {
                    event: 'placement:updated',
                    placementId: '',
                    zoneId,
                    timestamp: new Date().toISOString()
                }
            });
        });

        // Short-lived per-route cache in front of the resolver. Every page
        // render resolves its route's widgets, so a burst of page requests
        // would otherwise repeat the placement query and every data fetcher.
        // WidgetsService clears it on every write.
        this.routeCache = new WidgetRouteCache<IPreparedRoute>();

        // One schema check for every path that hands a fetcher settings from
        // outside the code: placements saved by an operator, and widgets an
        // author embeds in a page or post body. Both instances apply the same
        // rules. The admin one reports every bad field, which the placement
        // form shows beside the inputs. The embed one stops at the first,
        // because an embed is re-checked on every public page request and its
        // failure only reaches a log line.
        const configValidator = new InstanceConfigValidator(this.logger, { allErrors: true });
        const embedConfigValidator = new InstanceConfigValidator(this.logger, { allErrors: false });

        // Singleton-backed unified widgets service. Composes the internal
        // collaborators behind one IWidgetsService surface.
        WidgetsService.setDependencies(
            this.zoneRegistry,
            this.widgetTypeRegistry,
            this.placementService,
            this.placementResolver,
            this.routeCache,
            this.zoneLayoutService,
            new EmbedResolver(this.widgetTypeRegistry, embedConfigValidator, this.logger),
            this.logger
        );
        this.widgetsService = WidgetsService.getInstance();

        // Admin controllers consume the unified service exclusively —
        // they no longer reach into the registries or placement
        // service directly.
        // Zone CSS shapes the zone's own flex container, so it stays
        // declarations-only. Placement CSS also accepts nested rules,
        // because the elements an operator wants to style sit inside the
        // widget rather than on its outer element.
        this.zonesController = new ZonesController(
            this.widgetsService,
            this.logger,
            new ScopedCssValidator(this.logger, { allowNestedRules: false })
        );
        this.widgetTypesController = new WidgetTypesController(this.widgetsService, this.logger);
        this.placementsController = new PlacementsController(
            this.widgetsService,
            this.logger,
            new ScopedCssValidator(this.logger, { allowNestedRules: true }),
            configValidator
        );

        this.logger.info('Widgets module initialized');
    }

    /**
     * Activate the module.
     *
     * Publishes `'widgets'` on the service registry, registers the
     * core zone catalog through the public service (so core uses the
     * same code path plugins do), mounts the three admin routers, and
     * seeds the System menu entry.
     */
    async run(): Promise<void> {
        this.logger.info('Running widgets module...');

        // Publish the single public surface. Done first so any code
        // that runs synchronously below (none currently) and every
        // subsequent plugin init can consume the service through the
        // registry without a fallback.
        this.serviceRegistry.register('widgets', this.widgetsService);
        this.logger.info("Registered IWidgetsService on service registry as 'widgets'");

        // Register the core zone catalog. Plain-data descriptors are
        // routed through the public service so the registry's
        // admission flow is the same one plugins exercise.
        for (const descriptor of CORE_ZONE_DESCRIPTORS) {
            this.widgetsService.registerZone(descriptor, 'core');
        }
        this.logger.info(
            { coreZoneCount: CORE_ZONE_DESCRIPTORS.length },
            'Core zone catalog registered'
        );

        // Register the core widget-type catalog (raw text/HTML, world
        // clocks, block ticker, sign-in button, and the rest). Built via
        // factory so the block-ticker fetcher can resolve the `'blockchain'`
        // service from the registry at fetch time, and the sign-in button
        // fetcher can read the branding image from the system configuration.
        // Routed through the public service as 'core'-owned so operators
        // place these types from /system/widgets exactly like
        // plugin-declared types.
        const coreWidgetTypeDescriptors = buildCoreWidgetTypeDescriptors({
            serviceRegistry: this.serviceRegistry,
            systemConfig: this.systemConfig
        });
        for (const descriptor of coreWidgetTypeDescriptors) {
            this.widgetsService.registerType(descriptor, 'core');
        }
        this.logger.info(
            { coreWidgetTypeCount: coreWidgetTypeDescriptors.length },
            'Core widget-type catalog registered'
        );

        const zonesRouter: Router = createZonesAdminRouter(this.zonesController);
        this.app.use(
            '/api/admin/system/zones',
            createAdminRateLimiter('system-zones'),
            requireAdmin,
            zonesRouter
        );
        this.logger.info('Zone introspection router mounted at /api/admin/system/zones');

        const widgetTypesRouter: Router = createWidgetTypesAdminRouter(this.widgetTypesController);
        this.app.use(
            '/api/admin/system/widget-types',
            createAdminRateLimiter('system-widget-types'),
            requireAdmin,
            widgetTypesRouter
        );
        this.logger.info('Widget-type introspection router mounted at /api/admin/system/widget-types');

        const placementsRouter: Router = createPlacementsAdminRouter(this.placementsController);
        this.app.use(
            '/api/admin/system/widgets/placements',
            createAdminRateLimiter('system-widget-placements'),
            requireAdmin,
            placementsRouter
        );
        this.logger.info('Placements admin router mounted at /api/admin/system/widgets/placements');

        // Seed the System menu entry. `MAIN_SYSTEM_CONTAINER_ID`
        // forces `requiresAdmin: true` via the parent-chain check in
        // `MenuService.create` — see [menu README → System Container].
        await this.menuService.create({
            namespace: 'main',
            label: 'Widgets',
            description: 'Place plugin widgets in zones and manage operator overrides.',
            url: '/system/widgets',
            icon: 'LayoutGrid',
            order: 35,
            parent: MAIN_SYSTEM_CONTAINER_ID,
            enabled: true
        });
        this.logger.info('Widgets admin menu entry seeded under the System container');

        // Register the in-page tab row as a namespaced menu (Submenu
        // Pattern). The nodes are memory-only and live outside the System
        // container, so the container's non-bypassable `requiresAdmin`
        // force does not reach them — the module sets `requiresAdmin` per
        // node itself. The page renders this namespace with MenuNavClient
        // instead of hand-rolling tabs.
        for (const tab of SUBMENU_TABS) {
            await this.menuService.create({
                namespace: WIDGETS_SUBMENU_NAMESPACE,
                label: tab.label,
                url: `/system/widgets?tab=${tab.tab}`,
                icon: tab.icon,
                order: tab.order,
                parent: null,
                enabled: true,
                requiresAdmin: true
            });
        }
        this.logger.info({ tabs: SUBMENU_TABS.length }, 'Widgets admin submenu registered');

        this.logger.info('Widgets module running');
    }

    /**
     * Accessor for the unified widgets service. Exposed for tests and
     * tooling that need direct access — production code consumes the
     * service through the service registry.
     */
    getWidgetsService(): WidgetsService {
        if (!this.widgetsService) {
            throw new Error('WidgetsModule not initialized - call init() first');
        }
        return this.widgetsService;
    }
}
