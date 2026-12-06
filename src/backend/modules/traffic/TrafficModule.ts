/**
 * @fileoverview Traffic module — cookieless behavioral analytics.
 *
 * Owns the ClickHouse `traffic_events` pipeline (`TrafficService`), Google
 * Search Console keyword integration (`GscService`), the User-Agent bot
 * classifier, geo/IP derivation, the admin traffic dashboard reads, and the
 * public traffic-event ingestion endpoints. Mounts
 * `/api/admin/users/{traffic,analytics}`, the public `/api/user/bootstrap`
 * (first touch) and `/api/user/track` (page navigation), and registers the
 * daily `gsc:fetch` job. Publishes `'traffic-ignore-list'` and
 * `'traffic-goals'`, the goal-recording service other components report
 * visitor goals through.
 *
 * Analytics are keyed off the cookieless `tronrelic_tid`, independent of
 * identity.
 *
 * Two-phase lifecycle: `init()` constructs services without activating; `run()`
 * mounts the routers and registers the scheduled job.
 */

import type { Express, Router } from 'express';
import type { ICacheService, IClickHouseService, IConsentService, ICurationService, IDatabaseService, IMenuService, IModule, IModuleMetadata, ISchedulerService, IServiceRegistry, ServiceWatchDisposer } from '@/types';
import { registerTrafficAiTools } from './ai-tools.js';
import { createListBotRulesTool, createProposeBotRuleTool } from './bot-rule-ai-tool.js';
import { logger } from '../../lib/logger.js';
import { MAIN_SYSTEM_CONTAINER_ID } from '../menu/index.js';
import { GscService } from './services/gsc.service.js';
import { GscArchive } from './services/GscArchive.js';
import { TrafficService } from './services/traffic.service.js';
import { IgnoredUsersService } from './services/ignored-users.service.js';
import { TrafficIgnoreList } from './services/TrafficIgnoreList.js';
import { TrafficGoalRecorder } from './services/TrafficGoalRecorder.js';
import { BotRulesService } from './services/bot-rules.service.js';
import { BotRuleAnalyticsService } from './services/bot-rule-analytics.service.js';
import { createBotRuleCurationType } from './services/bot-rule-curation-type.js';
import { FirstTouchStore } from './services/first-touch-store.js';
import { RedirectService } from './services/redirect.service.js';
import { initGeoIP } from './services/geo.service.js';
import { TrafficController } from './api/traffic.controller.js';
import { BootstrapController } from './api/bootstrap.controller.js';
import { RedirectsController } from './api/redirects.controller.js';
import { BotRulesController } from './api/bot-rules.controller.js';
import { createAdminTrafficRouter, createAdminAnalyticsRouter } from './api/traffic.routes.js';
import { createAdminBotRulesRouter } from './api/bot-rules.routes.js';
import { createBootstrapRouter, createPageEventRouter } from './api/bootstrap.routes.js';
import { createPublicRedirectsRouter, createAdminRedirectsRouter } from './api/redirects.routes.js';
import { requireAdmin } from '../../api/middleware/admin-auth.js';

/**
 * Dependencies the traffic module needs at bootstrap.
 */
export interface ITrafficModuleDependencies {
    /** Database service for the module's collections and the GSC key-value entries. */
    database: IDatabaseService;

    /** Cache service backing GSC fetch caching. */
    cacheService: ICacheService;

    /**
     * ClickHouse service for `traffic_events`. Optional — `undefined` when
     * `CLICKHOUSE_HOST` is unset; TrafficService then silently drops writes.
     */
    clickhouse: IClickHouseService | undefined;

    /** Express app — the module mounts its own admin router (IoC). */
    app: Express;

    /** Menu service for registering the /system/traffic admin menu item. */
    menuService: IMenuService;

    /** Scheduler for the daily GSC fetch job. Null when disabled. */
    scheduler: ISchedulerService | null;

    /**
     * Service registry. The analytics controller resolves the identity-owned
     * `'accounts'` and `'wallets'` services from it at request time for the
     * account/wallet-adoption overview panel.
     */
    serviceRegistry: IServiceRegistry;

    /**
     * The consent module's rule. The page-view endpoint asks it on every
     * request, so a visitor in a consent region who has not allowed analytics
     * is not recorded and never receives a `tronrelic_tid` cookie.
     */
    consent: IConsentService;
}

/**
 * Service registry name for the read-only ignore-list check
 * (`ITrafficIgnoreList`). Plugins cannot import this constant at runtime, so
 * they use the same string literal; the traffic README records it.
 */
export const TRAFFIC_IGNORE_LIST_SERVICE = 'traffic-ignore-list';

/**
 * Service registry name for recording goal events (`ITrafficGoals`). Plugins
 * cannot import this constant at runtime, so they use the same string literal;
 * the traffic README records it.
 */
export const TRAFFIC_GOALS_SERVICE = 'traffic-goals';

/**
 * Service registry name of the central curation queue. Spelled here rather
 * than imported from the curation module, which inits after this one, so the
 * traffic module does not depend on its code.
 */
const CURATION_SERVICE = 'curation';

/**
 * How often the bot rules are reloaded from MongoDB, so rules a migration
 * wrote directly take effect without a restart.
 */
const BOT_RULES_RELOAD_INTERVAL_MS = 60_000;

/**
 * Namespace for the `/system/traffic` in-page tab row. Rendered as a menu via
 * the Submenu Pattern (`MenuNavClient`) rather than a hand-rolled button row, so
 * the tabs inherit per-user gating, ordering, and live `menu:update` refresh and
 * a plugin could contribute a tab.
 */
const TRAFFIC_SUBMENU_NAMESPACE = 'traffic';

/**
 * The `/system/traffic` tab row. `order` is left-to-right position; `tab` is the
 * `?tab=` query key the page switches panels on. Icons are lucide names.
 */
const TRAFFIC_SUBMENU_TABS: ReadonlyArray<{ label: string; tab: string; icon: string; order: number }> = [
    { label: 'Analytics', tab: 'analytics', icon: 'BarChart3', order: 0 },
    { label: 'Visitors', tab: 'visitors', icon: 'Users', order: 1 },
    // Goals sits beside the visitor views because it answers the question
    // they lead to: what those visitors went on to do, and where they came from.
    { label: 'Goals', tab: 'goals', icon: 'Target', order: 2 },
    { label: 'Crawlers', tab: 'crawlers', icon: 'Bot', order: 3 },
    { label: 'SEO', tab: 'seo', icon: 'Search', order: 4 },
    { label: 'Redirects', tab: 'redirects', icon: 'CornerUpRight', order: 5 },
    { label: 'AI', tab: 'ai', icon: 'Sparkles', order: 6 },
    // Schedules, Database, and Logs put this module's job, its MongoDB
    // collections and ClickHouse tables, and its log entries on its own page,
    // so an operator looking into a stale Search Console fetch or a missing
    // bot label does not leave for /system/scheduler, /system/database, or
    // /system/logs and pick this module's rows out of the whole deployment's.
    // Each panel is a core component scoped to this module.
    { label: 'Schedules', tab: 'schedules', icon: 'Clock', order: 7 },
    { label: 'Database', tab: 'database', icon: 'Database', order: 8 },
    { label: 'Logs', tab: 'logs', icon: 'ScrollText', order: 9 },
    // Settings sits last, after every tab that reports what the module is
    // doing, because it changes that state and is opened far less often.
    { label: 'Settings', tab: 'settings', icon: 'Settings', order: 10 }
];

/**
 * Name of the daily Search Console fetch job.
 *
 * It keeps the `gsc:` prefix rather than taking the module id, because the
 * scheduler stores an operator's schedule and enabled switch in
 * `scheduler_configs` under the job name, and a rename would silently drop
 * both. The Schedules tab on `/system/traffic` filters on this `gsc:` prefix
 * (and on `traffic:`, for any job added later under the module id), and keeps
 * its own copy of both literals because frontend code cannot import backend
 * code.
 */
const GSC_FETCH_JOB = 'gsc:fetch';

/**
 * Cookieless traffic analytics module.
 */
export class TrafficModule implements IModule<ITrafficModuleDependencies> {
    /** Module metadata for introspection and logging. */
    readonly metadata: IModuleMetadata = {
        id: 'traffic',
        name: 'Traffic',
        version: '1.0.0',
        description: 'Cookieless behavioral analytics, GSC integration, and bot classification'
    };

    private app!: Express;
    private menuService!: IMenuService;
    private scheduler!: ISchedulerService | null;
    private serviceRegistry!: IServiceRegistry;

    /**
     * Disposer for the `'ai-tools'` registry watch. Held so the subscription can
     * be torn down symmetrically; modules run for the process lifetime, so this
     * is never called today.
     */
    private unwatchAiTools: ServiceWatchDisposer | null = null;

    /**
     * Disposer for the `'curation'` watch that registers the `traffic:bot-rule`
     * type. Held for symmetry; modules run for the process lifetime.
     */
    private unwatchCuration: ServiceWatchDisposer | null = null;

    /** Stops the periodic bot-rule reload. Held for symmetry, never called today. */
    private stopBotRulesReload: (() => void) | null = null;

    private gscService!: GscService;
    private trafficService!: TrafficService;
    private ignoredUsersService!: IgnoredUsersService;
    private trafficIgnoreList!: TrafficIgnoreList;
    private trafficGoalRecorder!: TrafficGoalRecorder;
    private botRulesService!: BotRulesService;
    private botRuleAnalytics!: BotRuleAnalyticsService;
    private redirectService!: RedirectService;
    private trafficController!: TrafficController;
    private bootstrapController!: BootstrapController;
    private redirectsController!: RedirectsController;
    private botRulesController!: BotRulesController;

    private readonly logger = logger.child({ module: 'traffic' });

    /**
     * Construct the analytics services and controller. Does not mount routes
     * or register the scheduled job (that is `run()`).
     *
     * @param dependencies - Injected database, cache, ClickHouse, app, scheduler.
     */
    async init(dependencies: ITrafficModuleDependencies): Promise<void> {
        this.logger.info('Initializing traffic module...');

        this.app = dependencies.app;
        this.menuService = dependencies.menuService;
        this.scheduler = dependencies.scheduler;
        this.serviceRegistry = dependencies.serviceRegistry;

        // Initialize GeoIP lookup for country detection (non-blocking).
        await initGeoIP();

        // GscService — Google Search Console keyword integration. Fetches are
        // stored in, and every read served from, the permanent ClickHouse
        // archive (disabled without ClickHouse).
        const gscArchive = new GscArchive(dependencies.clickhouse, this.logger);
        GscService.setDependencies(dependencies.database, dependencies.cacheService, this.logger, gscArchive);
        this.gscService = GscService.getInstance();

        // TrafficService — ClickHouse traffic_events. ClickHouse is optional;
        // when undefined the service no-ops. See PLAN-traffic-events.md.
        TrafficService.setDependencies(dependencies.clickhouse, this.logger);
        this.trafficService = TrafficService.getInstance();

        // Ignore list — registered accounts excluded from every stat. Load the
        // persisted ids into TrafficService's cache now so the always-on
        // exclusion is live from the first read, not the first mutation.
        IgnoredUsersService.setDependencies(dependencies.database, this.logger);
        this.ignoredUsersService = IgnoredUsersService.getInstance();
        await this.ignoredUsersService.createIndexes();
        await this.trafficService.setIgnoredUserIds(await this.ignoredUsersService.getIds());

        // Read-only view of that cache for other components; published in run().
        this.trafficIgnoreList = new TrafficIgnoreList(this.trafficService);

        // Bot rules — operator conditions that label automated traffic the
        // built-in classifier misses. Loaded now so classification uses them
        // from the first event. The analytics service backs their preview,
        // match counts, and suggestions.
        BotRulesService.setDependencies(dependencies.database, this.logger);
        this.botRulesService = BotRulesService.getInstance();
        await this.botRulesService.createIndexes();
        await this.botRulesService.load();
        this.botRuleAnalytics = new BotRuleAnalyticsService(dependencies.clickhouse, this.logger);

        // One in-memory record of each cookie's page load. The bootstrap
        // controller writes it on a page load and reads it for a page report,
        // and the goal recorder reads it for a goal, so both must hold this
        // same instance for a goal to be labeled the way a page report is.
        const firstTouchStore = new FirstTouchStore();

        // Goal recording for other components, published in run(). It shares
        // the page beacon's bot rules, page-load memory, and consent rule, and
        // asks the ignore list only for goals from visitors without analytics
        // consent, whose rows carry no tid to filter at read time.
        this.trafficGoalRecorder = new TrafficGoalRecorder(
            this.trafficService,
            this.botRulesService,
            firstTouchStore,
            dependencies.consent,
            this.trafficIgnoreList,
            this.logger
        );

        // RedirectService — admin-managed legacy-URL 301/302 map. Rules live in
        // Mongo and are served to the edge middleware, so operators add
        // redirects without a deploy. Migration 017 seeds the initial legacy
        // set; operators add/edit the rest from the /system/traffic Redirects tab.
        RedirectService.setDependencies(dependencies.database, this.logger);
        this.redirectService = RedirectService.getInstance();
        await this.redirectService.createIndexes();

        // Admin dashboard reads against traffic_events aggregates, plus the
        // analytics + GSC surface. Resolves account/wallet services from the
        // registry at request time.
        this.trafficController = new TrafficController(
            this.trafficService,
            this.gscService,
            this.ignoredUsersService,
            dependencies.serviceRegistry,
            this.logger
        );

        // Slim first-touch analytics bootstrap (no identity, no Mongo). Reads the
        // bot rules from memory to classify each event, and keeps each cookie's
        // page load briefly in memory for the rules' network-mismatch test and
        // the classifier's forged-referrer check. Also asks the consent module,
        // per page event, whether the visitor allowed the analytics cookie.
        this.bootstrapController = new BootstrapController(
            this.trafficService,
            this.botRulesService,
            firstTouchStore,
            dependencies.consent,
            this.logger
        );

        // Admin management of the bot rules.
        this.botRulesController = new BotRulesController(this.botRulesService, this.botRuleAnalytics, this.logger);

        // Admin redirect management + the public feed the edge middleware polls,
        // plus redirect-hit ingestion and windowed analytics (redirect_events via
        // TrafficService).
        this.redirectsController = new RedirectsController(
            this.redirectService,
            this.trafficService,
            this.botRulesService,
            this.logger
        );

        this.logger.info('Traffic module initialized');
    }

    /**
     * Mount the admin traffic + analytics routers, the public bootstrap router,
     * and register the GSC fetch job.
     *
     * This module runs before the identity module, so its specific
     * `/api/admin/users/{traffic,analytics}` prefixes register ahead of
     * identity's `/api/admin/users` account-directory catch-all and win over
     * its `/:id` matcher.
     */
    async run(): Promise<void> {
        this.logger.info('Running traffic module...');

        try {
            await this.menuService.create({
                namespace: 'main',
                label: 'Traffic',
                url: '/system/traffic',
                icon: 'Activity',
                order: 26,
                parent: MAIN_SYSTEM_CONTAINER_ID,
                enabled: true
            });

            this.logger.info('Traffic menu item registered under the System container');

            // In-page tab row as a namespaced menu (Submenu Pattern). Nodes are
            // memory-only and live outside the System container, so the
            // container's non-bypassable requiresAdmin force does not reach them
            // — each node sets requiresAdmin itself. The page renders this
            // namespace with MenuNavClient instead of hand-rolling the tabs.
            for (const tab of TRAFFIC_SUBMENU_TABS) {
                await this.menuService.create({
                    namespace: TRAFFIC_SUBMENU_NAMESPACE,
                    label: tab.label,
                    url: `/system/traffic?tab=${tab.tab}`,
                    icon: tab.icon,
                    order: tab.order,
                    parent: null,
                    enabled: true,
                    requiresAdmin: true
                });
            }
            this.logger.info('Traffic submenu tab nodes registered');
        } catch (error) {
            this.logger.error({ error }, 'Failed to register traffic menu item');
            throw new Error(`Failed to register traffic menu item: ${error instanceof Error ? error.message : 'Unknown error'}`);
        }

        const adminTrafficRouter: Router = createAdminTrafficRouter(this.trafficController);
        this.app.use('/api/admin/users/traffic', requireAdmin, adminTrafficRouter);
        this.logger.info('Admin traffic router mounted at /api/admin/users/traffic');

        // Analytics dashboard router. Mounts ahead of identity's
        // /api/admin/users account-directory catch-all (identity runs after
        // this module) so the analytics paths win over its `/:id` matcher.
        const adminAnalyticsRouter: Router = createAdminAnalyticsRouter(this.trafficController);
        this.app.use('/api/admin/users/analytics', requireAdmin, adminAnalyticsRouter);
        this.logger.info('Admin analytics router mounted at /api/admin/users/analytics');

        // Public slim bootstrap — no auth, mints the analytics cookies and
        // emits one traffic_events row. A literal sub-path under /api/user
        // (sibling of identity's /api/user/wallets); no /:id catch remains.
        const bootstrapRouter: Router = createBootstrapRouter(this.bootstrapController);
        this.app.use('/api/user/bootstrap', bootstrapRouter);
        this.logger.info('Bootstrap router mounted at /api/user/bootstrap');

        // Public page-event ingestion — the client-side route-change beacon
        // posts here on every navigation. Same controller as bootstrap; emits a
        // `page` row keyed on the tid and attributed to the account when present.
        const pageEventRouter: Router = createPageEventRouter(this.bootstrapController);
        this.app.use('/api/user/track', pageEventRouter);
        this.logger.info('Page-event router mounted at /api/user/track');

        // Public redirect feed — no auth. The Next.js edge middleware polls this
        // server-to-server (before any auth context exists) to learn the active
        // legacy-URL redirect map, just like the public bootstrap ingestion.
        const publicRedirectsRouter: Router = createPublicRedirectsRouter(this.redirectsController);
        this.app.use('/api/redirects', publicRedirectsRouter);
        this.logger.info('Public redirect feed mounted at /api/redirects');

        // Admin redirect management. Distinct prefix from the identity module's
        // /api/admin/users catch-all, so ordering is not load-bearing here.
        const adminRedirectsRouter: Router = createAdminRedirectsRouter(this.redirectsController);
        this.app.use('/api/admin/redirects', requireAdmin, adminRedirectsRouter);
        this.logger.info('Admin redirects router mounted at /api/admin/redirects');

        // Bot rule management. Its own prefix, outside /api/admin/users, so
        // identity's catch-all ordering does not apply.
        const adminBotRulesRouter: Router = createAdminBotRulesRouter(this.botRulesController);
        this.app.use('/api/admin/traffic/bot-rules', requireAdmin, adminBotRulesRouter);
        this.logger.info('Admin bot-rules router mounted at /api/admin/traffic/bot-rules');

        // Reload the rules every minute so rules a migration wrote directly
        // take effect without a restart.
        this.stopBotRulesReload = this.botRulesService.startPeriodicReload(BOT_RULES_RELOAD_INTERVAL_MS);

        // Register the `traffic:bot-rule` curation type whenever curation is
        // available. The curation module runs after this one, so watch rather
        // than resolve once; registerType tolerates re-registration. This is
        // what backs the propose tool's verifiable curationTypeId binding.
        const botRuleCurationType = createBotRuleCurationType(this.botRulesService, this.logger);
        this.unwatchCuration = this.serviceRegistry.watch<ICurationService>(CURATION_SERVICE, {
            onAvailable: (curation) => {
                curation.registerType(botRuleCurationType, this.metadata.id);
                this.logger.info('Registered the traffic:bot-rule curation type');
            }
        });

        // Publish the ignore-list check so plugins that count visitor activity
        // (such as resource-markets' affiliate clicks) exclude the same people
        // the dashboard does. Published here rather than in init() so it is
        // visible only once the module is fully running.
        this.serviceRegistry.register(TRAFFIC_IGNORE_LIST_SERVICE, this.trafficIgnoreList);
        this.logger.info(`Ignore-list check published as '${TRAFFIC_IGNORE_LIST_SERVICE}'`);

        // Publish goal recording so components that own a visitor action
        // worth measuring (such as resource-markets' outbound market links)
        // get it attributed with this module's rules instead of counting it
        // themselves.
        this.serviceRegistry.register(TRAFFIC_GOALS_SERVICE, this.trafficGoalRecorder);
        this.logger.info(`Goal recording published as '${TRAFFIC_GOALS_SERVICE}'`);

        // Daily GSC fetch (3 AM). SchedulerService supports late registration.
        // Skipped without ClickHouse, where the fetch has nowhere to go, or
        // without credentials. The module's logger goes with the job so the
        // scheduler's own failure entry lands on this module's Logs tab.
        if (this.scheduler) {
            this.scheduler.register(GSC_FETCH_JOB, '0 3 * * *', async () => {
                if (this.gscService.canStore() && await this.gscService.isConfigured()) {
                    await this.gscService.fetchAndStore();
                }
            }, { logger: this.logger });
            this.logger.info('GSC fetch job registered');
        } else {
            this.logger.info('Scheduler disabled — GSC fetch job not registered');
        }

        // Read-only AI tools over the analytics surface, plus the two bot-rule
        // tools: a read of the rules and their match counts, and the proposal
        // tool, whose every effect is held for a curator. Watched rather than
        // resolved once: the ai-tools module publishes its registry during
        // `run()`, and bootstrap order does not guarantee it has done so yet.
        const listBotRulesTool = createListBotRulesTool({
            rules: this.botRulesService,
            analytics: this.botRuleAnalytics,
            logger: this.logger
        });
        const proposeBotRuleTool = createProposeBotRuleTool({
            rules: this.botRulesService,
            analytics: this.botRuleAnalytics,
            getCuration: () => this.serviceRegistry.get<ICurationService>(CURATION_SERVICE),
            logger: this.logger
        });
        this.unwatchAiTools = registerTrafficAiTools(
            this.serviceRegistry,
            this.trafficService,
            this.gscService,
            this.redirectService,
            [listBotRulesTool, proposeBotRuleTool],
            this.logger
        );

        this.logger.info('Traffic module running');
    }
}
