/**
 * @fileoverview Sanctions module: the list of sanctioned countries and
 * regions, and the location check other components ask before serving
 * something a US person may not provide there. Managed at `/system/sanctions`.
 *
 * Why a module rather than a plugin: it is a compliance control that plugins
 * such as the resource-markets referral links depend on, and an operator must
 * not be able to lose it by disabling a plugin. With the main switch off it
 * restricts nobody, which is how it ships.
 *
 * It also owns the request monitor, which logs a warning when a backend
 * request matches the country or region list. Bootstrap mounts the monitor's
 * middleware in front of the `/api` router before this module initializes,
 * because a middleware added in `run()` would come after that router and never
 * see its requests. The middleware does nothing until `run()` switches it on.
 */

import type { Express, Request, RequestHandler, Router } from 'express';
import type { IDatabaseService, IMenuService, IModule, IModuleMetadata, IServiceRegistry } from '@/types';
import { logger } from '../../lib/logger.js';
import { requireAdmin } from '../../api/middleware/admin-auth.js';
import { createAdminRateLimiter } from '../../api/middleware/rate-limit.js';
import { MAIN_SYSTEM_CONTAINER_ID } from '../menu/index.js';
import { ensureSanctionsIndexes } from './database/index.js';
import { SanctionsService } from './services/sanctions.service.js';
import { SanctionsMonitorStore, type ISanctionsMonitorRedis } from './services/sanctions-monitor-store.js';
import { SanctionsRequestMonitor, type ISanctionsMonitoredRequest } from './services/sanctions-request-monitor.js';
import { SanctionsAdminController } from './api/sanctions-admin.controller.js';
import { createSanctionsAdminRouter } from './api/sanctions.routes.js';

/** Name the sanctions service is published under in the service registry. */
export const SANCTIONS_SERVICE_NAME = 'sanctions';

/**
 * Menu namespace holding the page's in-page tab row. Kept out of `main` so
 * the tabs never appear in the site navigation; only the page's own
 * `MenuNavClient` reads it (the menu module's Submenu Pattern).
 */
const SUBMENU_NAMESPACE = 'sanctions';

/**
 * The page's tab row, declared as menu nodes so it inherits per-user gating,
 * ordering, and live refresh. Settings holds the switch, both lists, and the
 * check of the admin's own request. Database and Logs are the tabs every
 * module owning storage and an admin page carries; Logs is also the record of
 * every change to the list.
 */
const SUBMENU_TABS: ReadonlyArray<{ label: string; tab: string; icon: string; order: number }> = [
    { label: 'Settings', tab: 'settings', icon: 'Settings', order: 0 },
    { label: 'Database', tab: 'database', icon: 'Database', order: 1 },
    { label: 'Logs', tab: 'logs', icon: 'ScrollText', order: 2 }
];

/** Dependencies the sanctions module needs at bootstrap. */
export interface ISanctionsModuleDependencies {
    /** Core database service backing the settings collection. */
    database: IDatabaseService;
    /** Registry the module publishes `'sanctions'` onto. */
    serviceRegistry: IServiceRegistry;
    /** Menu service for the admin nav entry and the page's tab row. */
    menuService: IMenuService;
    /** Express app the module mounts its admin router onto. */
    app: Express;
    /**
     * Shared Redis client the request monitor de-duplicates warnings in, so a
     * restart does not log every active source again. Null keeps the markers
     * in memory.
     */
    redis: ISanctionsMonitorRedis | null;
    /**
     * Secret the monitor hashes a visitor's network range with. Bootstrap
     * passes the traffic module's salt, so no new secret is needed.
     */
    sourceHashSalt: string;
}

/**
 * Read the parts of an Express request the monitor needs. The path drops the
 * query string, which can carry tokens.
 *
 * @param req - The incoming request.
 * @returns The request as the monitor reads it.
 */
function toMonitoredRequest(req: Request): ISanctionsMonitoredRequest {
    return {
        headers: req.headers,
        ip: req.ip,
        method: req.method,
        path: req.originalUrl.split('?')[0],
        userId: req.authSession?.user.id
    };
}

/**
 * Two-phase module: `init()` wires the service and index, `run()` publishes
 * the service, mounts the admin router, and registers the admin page.
 */
export class SanctionsModule implements IModule<ISanctionsModuleDependencies> {
    readonly metadata: IModuleMetadata = {
        id: 'sanctions',
        name: 'Sanctions',
        version: '1.0.0',
        description: 'The sanctioned countries and regions list, and the location check components ask before serving restricted offers.'
    };

    private serviceRegistry!: IServiceRegistry;
    private menuService!: IMenuService;
    private app!: Express;
    private service!: SanctionsService;
    private monitor!: SanctionsRequestMonitor;
    private initialized = false;
    /** Set by `run()`; until then the monitor middleware passes requests straight on. */
    private monitoring = false;
    private readonly logger = logger.child({ module: 'sanctions' });

    /**
     * Phase 1: build the service and the request monitor, and make sure the
     * index exists.
     *
     * @param deps - Injected collaborators.
     */
    async init(deps: ISanctionsModuleDependencies): Promise<void> {
        this.serviceRegistry = deps.serviceRegistry;
        this.menuService = deps.menuService;
        this.app = deps.app;

        await ensureSanctionsIndexes(deps.database);

        SanctionsService.setDependencies({ database: deps.database, logger: this.logger });
        this.service = SanctionsService.getInstance();
        this.monitor = new SanctionsRequestMonitor({
            sanctions: this.service,
            store: new SanctionsMonitorStore(deps.redis, this.logger),
            sourceHashSalt: deps.sourceHashSalt,
            logger: this.logger
        });

        this.initialized = true;
        this.logger.info('Sanctions module initialized');
    }

    /**
     * The middleware bootstrap mounts in front of the `/api` router. It starts
     * the monitor's check without waiting for it and always calls `next()`
     * at once, so a slow or failing check never delays or breaks a request.
     *
     * Safe to mount before `init()`: it reads the monitor only when a request
     * arrives, and passes every request straight on until `run()` has run.
     *
     * @returns An Express middleware.
     */
    requestMonitor(): RequestHandler {
        /**
         * Start the check for this request, then continue the chain.
         *
         * @param req - The incoming request.
         * @param _res - Unused; the monitor never writes a response.
         * @param next - Continues to the `/api` router.
         */
        return (req, _res, next): void => {
            if (this.monitoring) {
                void this.monitor.observe(toMonitoredRequest(req));
            }
            next();
        };
    }

    /**
     * Phase 2: publish `'sanctions'`, switch the request monitor on, mount the
     * admin router, and register the admin nav entry and tab row.
     */
    async run(): Promise<void> {
        if (!this.initialized) {
            throw new Error('SanctionsModule.run() called before init()');
        }

        this.serviceRegistry.register(SANCTIONS_SERVICE_NAME, this.service);
        this.monitoring = true;

        const adminController = new SanctionsAdminController(this.service, this.logger);
        const adminRouter: Router = createSanctionsAdminRouter(adminController);
        this.app.use('/api/admin/system/sanctions', createAdminRateLimiter('sanctions-admin'), requireAdmin, adminRouter);

        // Admin nav entry under the System container, beside Consent. Memory-only,
        // re-created each boot; the container forces `requiresAdmin` on it.
        await this.menuService.create({
            namespace: 'main',
            label: 'Sanctions',
            url: '/system/sanctions',
            icon: 'ShieldBan',
            order: 44,
            parent: MAIN_SYSTEM_CONTAINER_ID,
            enabled: true
        });

        // The tab nodes live outside the System container, so the container's
        // forced admin gate does not reach them; each sets `requiresAdmin`.
        for (const tab of SUBMENU_TABS) {
            await this.menuService.create({
                namespace: SUBMENU_NAMESPACE,
                label: tab.label,
                url: `/system/sanctions?tab=${tab.tab}`,
                icon: tab.icon,
                order: tab.order,
                parent: null,
                enabled: true,
                requiresAdmin: true
            });
        }

        this.logger.info('Sanctions module running; admin router mounted at /api/admin/system/sanctions');
    }

    /**
     * Expose the sanctions service for bootstrap wiring and tests.
     *
     * @returns The configured singleton.
     * @throws When called before `init()`, which is a bootstrap ordering bug.
     */
    getSanctionsService(): SanctionsService {
        if (!this.initialized) {
            throw new Error('SanctionsModule.getSanctionsService() called before init()');
        }
        return this.service;
    }
}
