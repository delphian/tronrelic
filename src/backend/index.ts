/**
 * @fileoverview Application entry point with two-phase lifecycle.
 *
 * Orchestrates startup using a strict init/run separation pattern. All modules
 * and services complete their init() phase before any starts run(), ensuring
 * predictable startup and fail-fast behavior.
 *
 * This pattern applies to all initializable components—modules, services, and
 * infrastructure. Components in "Supporting Functions" are legacy singletons
 * awaiting migration to the two-phase pattern.
 *
 * @module index
 */

import { execSync } from 'node:child_process';
import { writeSync } from 'node:fs';
import http from 'node:http';
import { env } from './config/env.js';
import { collectDeploymentSecrets } from './config/collectDeploymentSecrets.js';
import { SecretScrubber } from './lib/SecretScrubber.js';
import { QueueService } from './services/queue.service.js';
import { createExpressApp } from './loaders/express.js';
import { errorHandler } from './api/middleware/error-handler.js';
import { connectDatabase } from './loaders/database.js';
import { createRedisClient, disconnectRedis, getRedisClient } from './loaders/redis.js';
import { logger, createLogger } from './lib/logger.js';
import { WebSocketService } from './services/websocket.service.js';
import { loadPlugins } from './loaders/plugins.js';
import { ServiceRegistry } from './services/service-registry.js';
import { ContentRegistry, CONTENT_TYPES_SERVICE } from './services/content-registry.js';
import { ContentTypesController, createContentTypesAdminRouter } from './services/content-types-admin.js';
import { ContentRouter, CONTENT_ROUTER_SERVICE } from './services/content-router.js';
import { ContentService, CONTENT_SERVICE } from './services/content-service.js';
import { registerContentAiTools } from './services/content-ai-tools.js';
import { ContentTranslationsController, createContentTranslationsAdminRouter } from './services/content-translations-admin.js';
import { ContentTranslationSuggestionJobs } from './services/ContentTranslationSuggestionJobs.js';
import { ClassificationGate, AllowAllRoutingPolicy } from './services/content-routing-gate.js';
import { ContentRouterController, createContentRouterAdminRouter } from './services/content-router-admin.js';
import { createInternalPublishSink } from './services/internal-publish-sink.js';
import { HookRegistry, HooksController, createHooksAdminRouter, SsrHeadFragmentsController, SsrHtmlAttributesController, createSsrRouter } from './hooks/index.js';
import { requireAdmin } from './api/middleware/admin-auth.js';
import { createAdminRateLimiter } from './api/middleware/rate-limit.js';
import { SchedulerModule } from './modules/scheduler/index.js';
import { MenuModule, MAIN_SYSTEM_CONTAINER_ID } from './modules/menu/index.js';
import { LogsModule } from './modules/logs/index.js';
import { DatabaseModule } from './modules/database/index.js';
import { ClickHouseModule } from './modules/clickhouse/index.js';
import { ClickHouseAccountsModule, ADDRESS_EXPLORER_ACCOUNT_ID, COUNTERPARTY_CHECK_ACCOUNT_ID, FEES_PAID_ACCOUNT_ID } from './modules/clickhouse-accounts/index.js';
import { AddressExplorerModule } from './modules/address-explorer/index.js';
import { MarkdownModule } from './modules/markdown/index.js';
import { PagesModule, PageService } from './modules/pages/index.js';
import { WidgetsModule } from './modules/widgets/index.js';
import { IdentityModule } from './modules/identity/index.js';
import { TrafficModule } from './modules/traffic/index.js';
import { AccountHistoryModule } from './modules/account-history/index.js';
import { PriceHistoryModule } from './modules/price-history/index.js';
import { ProvidersModule, ProviderConfigService, TronScanClient } from './modules/providers/index.js';
import { ValuationModule } from './modules/valuation/index.js';
import { AddressTagsModule } from './modules/address-tags/index.js';
import { LocalizationModule, LocalizationService } from './modules/localization/index.js';
import { ConsentModule } from './modules/consent/index.js';
import { SanctionsModule } from './modules/sanctions/index.js';
import { ToolsModule } from './modules/tools/index.js';
import { AiToolsModule, createAccountEndUserResolver } from './modules/ai-tools/index.js';
import { McpModule, McpClientAdmissionPolicy, MCP_ALLOWED_CLIENT_HOSTS } from './modules/mcp/index.js';
import { CurationModule } from './modules/curation/index.js';
import { NotificationsModule } from './modules/notifications/index.js';
import { SyndicationModule } from './modules/syndication/index.js';
import { BlockchainObserverService } from './services/blockchain-observer/index.js';
import { SystemConfigService } from './services/system-config/index.js';
import { CacheService } from './services/cache.service.js';
import { ChainParametersFetcher } from './modules/chain-parameters/chain-parameters-fetcher.js';
import { ChainParametersService } from './modules/chain-parameters/chain-parameters.service.js';
import { BlockchainService } from './modules/blockchain/blockchain.service.js';
import { TransactionDetailService } from './modules/blockchain/transaction-detail.service.js';
import { BlockchainNodeService } from './modules/blockchain/node/BlockchainNodeService.js';
import { registerNodeAiTools } from './modules/blockchain/node/registerNodeAiTools.js';
import { registerChainQueryAiTools } from './modules/blockchain/chain-query/registerChainQueryAiTools.js';
import { createAddressActivityReader } from './modules/blockchain/chain-query/AddressActivityReader.js';
import { createCounterpartyChainReader } from './modules/blockchain/chain-query/CounterpartyChainReader.js';
import { createFeesPaidChainReader } from './modules/blockchain/chain-query/FeesPaidChainReader.js';
import { AnonymousCallerKeyer } from './modules/mcp/services/AnonymousCallerKeyer.js';
import { TronScanCounterpartySecuritySource } from './modules/tools/services/TronScanCounterpartySecuritySource.js';
import { TronGridClient } from './modules/blockchain/tron-grid.client.js';
import { BlockEmitter } from './modules/blockchain/block-emitter.js';
import { UsdtParametersFetcher } from './modules/usdt-parameters/usdt-parameters-fetcher.js';
import { UsdtParametersService } from './modules/usdt-parameters/usdt-parameters.service.js';
import { createApiRouter } from './api/routes/index.js';
import { PluginManagerService } from './services/plugin-manager.service.js';
import type { Express } from 'express';
import type { IDatabaseService, IMenuService, IMenuNode, IPluginManifest, IServiceRegistry, IHookRegistry, IContentRegistry, IContentRouter, IClickHouseService } from '@/types';

/**
 * How long shutdown waits for blocks already committed to MongoDB to reach the
 * ClickHouse chain data before the process exits.
 *
 * Five seconds was too short in production: a deploy while sync was behind left
 * hundreds of blocks waiting and the drain timed out, so they were missing from
 * ClickHouse with no gap recorded. The chain data repair job refills such blocks
 * now, but every block written here is one it does not have to refetch. The
 * backend container's `stop_grace_period` in `docker-compose.yml` is 30 seconds,
 * which leaves time after this for the rest of shutdown before Docker kills the
 * process; raise the two together.
 */
const CHAIN_DATA_SHUTDOWN_DRAIN_MS = 20_000;

// ─────────────────────────────────────────────────────────────────────────────
// Port Diagnostics
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Identify and log the process holding a port when EADDRINUSE occurs.
 *
 * Scans /proc/net/tcp6 (then /proc/net/tcp) for the hex-encoded port to
 * find the owning inode, then walks /proc/[pid]/fd/ to match that inode
 * back to a PID. This works without root because /proc entries are readable
 * by the owning user. Falls back to lsof/fuser if /proc parsing fails.
 *
 * @param port - The port number that is already in use
 */
function identifyPortHolder(port: number): void {
    const hexPort = port.toString(16).toUpperCase().padStart(4, '0');

    // Try /proc/net approach first — no elevated privileges needed
    for (const netFile of ['/proc/net/tcp6', '/proc/net/tcp']) {
        try {
            const lines = execSync(`grep ":${hexPort} " ${netFile} 2>/dev/null`, {
                encoding: 'utf8', timeout: 3000
            }).trim().split('\n').filter(Boolean);

            for (const line of lines) {
                const cols = line.trim().split(/\s+/);
                const state = cols[3];
                if (state !== '0A') continue; // 0A = LISTEN

                const inode = cols[9];
                try {
                    const pid = execSync(
                        `find /proc/[0-9]*/fd -lname 'socket:\\[${inode}\\]' 2>/dev/null | head -1 | cut -d/ -f3`,
                        { encoding: 'utf8', timeout: 3000 }
                    ).trim();

                    if (pid) {
                        const cmdline = execSync(
                            `tr '\\0' ' ' < /proc/${pid}/cmdline 2>/dev/null`,
                            { encoding: 'utf8', timeout: 3000 }
                        ).trim();
                        writeSync(2, `[DIAGNOSTIC] Port ${port} held by PID ${pid}: ${cmdline}\n`);
                        return;
                    }
                } catch {
                    // fd walk failed — continue to fallback commands
                }
            }
        } catch {
            // /proc/net file unreadable or grep found nothing
        }
    }

    // Fallback to common CLI tools
    for (const cmd of [
        `lsof -i :${port} -sTCP:LISTEN -P -n 2>/dev/null`,
        `fuser -v ${port}/tcp 2>&1`,
    ]) {
        try {
            const result = execSync(cmd, { encoding: 'utf8', timeout: 3000 }).trim();
            if (result) {
                writeSync(2, `[DIAGNOSTIC] ${cmd}\n${result}\n`);
                return;
            }
        } catch {
            // Command unavailable or no results
        }
    }

    writeSync(2, `[DIAGNOSTIC] Could not identify process on port ${port}\n`);
}

// ─────────────────────────────────────────────────────────────────────────────
// Entry Point
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Main application entry point.
 *
 * Executes the complete startup sequence: infrastructure → modules → scheduler
 * → plugins → server. Registers SIGINT handler for graceful shutdown.
 *
 * @throws Logs error and exits with code 1 if bootstrap fails
 */
async function bootstrap(): Promise<void> {
    // Backstop for a rejected promise nothing awaited. Node's default for one
    // is to exit the process, so a single missed `.catch()` anywhere — a socket
    // handler, a fire-and-forget emit, a plugin callback — becomes a remote
    // crash any caller who can trigger it can repeat. That happened: one
    // malformed WebSocket `subscribe` stopped the backend. Registering a
    // listener replaces the exit with a log entry. Each such entry is still a
    // bug to fix at its source, so it is logged at fatal with the reason and
    // stack.
    //
    // `uncaughtException` is deliberately left at Node's default. A synchronous
    // throw that escapes every frame can leave shared state half-updated, and
    // restarting is the safer answer there.
    process.on('unhandledRejection', (reason: unknown) => {
        logger.fatal(
            { reason, stack: reason instanceof Error ? reason.stack : undefined },
            'Unhandled promise rejection; process kept alive, but the code that raised it needs a catch'
        );
    });

    try {
        const ctx = await bootstrapInit();
        await bootstrapRun(ctx);

        // Scheduler is now started by SchedulerModule.run() in bootstrapRun()

        try {
            await logger.waitUntilInitialized();
            // Pass scheduler to plugins for context.scheduler injection
            const scheduler = ctx.modules.scheduler.getSchedulerService();
            await loadPlugins(ctx.coreDatabase, scheduler, ctx.serviceRegistry, ctx.hookRegistry);
        } catch (pluginError) {
            logger.error({ pluginError, stack: pluginError instanceof Error ? pluginError.stack : undefined }, 'Plugin initialization failed');
        }

        // Register the admin Plugins dropdown AFTER loadPlugins so PluginMetadataService
        // has its dependencies injected and the initial reconciliation can observe the
        // plugins that were just activated. Bootstrap-time plugin activation bypasses
        // PluginManagerService.loadPlugin(), so no plugin:enabled events fire during
        // loadPlugins — a single post-load sync fills the dropdown, and the event
        // subscriptions set up here handle subsequent runtime enable/disable via
        // the admin UI (which does go through PluginManagerService).
        try {
            await registerPluginsAdminMenu(ctx.menuService);
        } catch (menuError) {
            logger.error({ menuError, stack: menuError instanceof Error ? menuError.stack : undefined }, 'Failed to register plugins admin menu');
        }

        // Register the error handler last, after the /api router, every module
        // router, and every plugin router is mounted. Express only searches
        // layers that come after the failing one, so registering it inside
        // createExpressApp() left it unreachable for route errors: a ZodError
        // from a request validator fell through to Express's default handler,
        // which answers with a 500 HTML page instead of the documented 400
        // JSON body.
        ctx.app.use(errorHandler);

        ctx.server.on('error', (err: NodeJS.ErrnoException) => {
            if (err.code === 'EADDRINUSE') {
                writeSync(2, `[FATAL] Port ${env.PORT} is already in use\n`);
                identifyPortHolder(env.PORT);
            } else {
                writeSync(2, `[FATAL] Server error: ${err.message}\n`);
            }

            // Delay briefly so concurrently can read from the pipe and display
            // the message before SIGKILL terminates the entire process group.
            setTimeout(() => process.kill(0, 'SIGKILL'), 200);
        });

        ctx.server.listen(env.PORT, () => {
            logger.info({ port: env.PORT }, 'Server listening');
        });

        const shutdown = async (signal: string) => {
            logger.info({ signal }, 'Received shutdown signal');
            ctx.modules.scheduler.stop();
            // The MCP accounting meter batches its ClickHouse rows on a
            // five-second interval, so whatever it holds now is lost once the
            // process exits. Drained before the blockchain wait below, because
            // that wait can use the container's whole stop grace period on its
            // own; the drain itself is bounded inside the module.
            await ctx.modules.mcp.stop();
            // Stops the block buffer so no new block can be committed, then
            // waits a bounded time for blocks already committed to MongoDB to
            // finish their ClickHouse chain data write. The order of those steps
            // lives inside the service that owns the pipeline.
            await BlockchainService.getInstance().shutdown(CHAIN_DATA_SHUTDOWN_DRAIN_MS);
            ctx.server.close();
            await disconnectRedis();
            process.exit(0);
        };

        process.on('SIGINT', () => void shutdown('SIGINT'));
        process.on('SIGTERM', () => void shutdown('SIGTERM'));
    } catch (error) {
        logger.error({ error }, 'Failed to bootstrap application');
        process.exit(1);
    }
}

void bootstrap();

// ─────────────────────────────────────────────────────────────────────────────
// Two-Phase Lifecycle (applies to all modules and services)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Shared context passed from init phase to run phase.
 *
 * Contains all initialized infrastructure and module instances needed by the
 * run phase. This typed contract ensures init produces everything run requires.
 */
interface BootstrapContext {
    app: Express;
    server: http.Server;
    pinoLogger: ReturnType<typeof createLogger>;
    coreDatabase: IDatabaseService;
    menuService: IMenuService;
    serviceRegistry: IServiceRegistry;
    hookRegistry: IHookRegistry;
    contentRegistry: IContentRegistry;
    contentRouter: IContentRouter;
    modules: {
        database: DatabaseModule;
        clickhouse: ClickHouseModule;
        clickhouseAccounts: ClickHouseAccountsModule;
        menu: MenuModule;
        logs: LogsModule;
        markdown: MarkdownModule;
        pages: PagesModule;
        widgets: WidgetsModule;
        identity: IdentityModule;
        traffic: TrafficModule;
        accountHistory: AccountHistoryModule;
        priceHistory: PriceHistoryModule;
        providers: ProvidersModule;
        valuation: ValuationModule;
        addressTags: AddressTagsModule;
        addressExplorer: AddressExplorerModule;
        localization: LocalizationModule;
        consent: ConsentModule;
        sanctions: SanctionsModule;
        tools: ToolsModule;
        notifications: NotificationsModule;
        curation: CurationModule;
        syndication: SyndicationModule;
        aiTools: AiToolsModule;
        mcp: McpModule;
        scheduler: SchedulerModule;
    };
}

/**
 * Init Phase: Create services, prepare resources.
 *
 * All components complete init() before any starts run(). This two-phase
 * pattern ensures predictable startup:
 *
 * - Init creates services and validates configuration (fail-fast)
 * - Components can reference each other without timing dependencies
 * - No routes are mounted, no side effects occur
 *
 * If any init() fails, the application exits before exposing partial state.
 *
 * @returns Context containing all initialized components and infrastructure
 * @throws If database, redis, or any component init() fails
 */
async function bootstrapInit(): Promise<BootstrapContext> {
    await connectDatabase();
    const redis = createRedisClient();
    await redis.connect();

    const pinoLogger = createLogger();
    const app = createExpressApp();
    const server = http.createServer(app);

    if (env.ENABLE_WEBSOCKETS) {
        WebSocketService.getInstance().initialize(server);
    }

    // Database module first (others depend on it)
    const databaseModule = new DatabaseModule();
    await databaseModule.init({ logger, app });
    const coreDatabase = databaseModule.getDatabaseService();
    app.locals.database = coreDatabase;

    // ClickHouse module (optional, skips if CLICKHOUSE_HOST not configured)
    const clickHouseModule = new ClickHouseModule();
    await clickHouseModule.init({ logger, app });

    // Inject ClickHouse into database service for migrations targeting ClickHouse
    const clickhouse = clickHouseModule.getClickHouseService();
    if (clickhouse) {
        coreDatabase.setClickHouseService(clickhouse);
    }

    // Service registry must exist before the menu module so MenuService can
    // publish itself as `'menu'` for late-binding consumers during run().
    // Constructed before the API router so request-time consumers (e.g. the
    // notifications route resolving `'wallets'` to verify wallet ownership)
    // hold the registry reference; the services they look up are registered
    // later in init() and resolved lazily per request.
    const serviceRegistry = new ServiceRegistry(logger);

    // Hook registry is the inverse of the service registry: plugins register
    // handlers against core-declared seams, where the service registry lets
    // plugins publish capabilities for consumers. Constructed before the API
    // router so request-time consumers hold the reference (the sitemap router
    // invokes `http.sitemapEntries`); plugin handlers register later in init()
    // on this same instance and are resolved when the seam fires per request.
    const hookRegistry = new HookRegistry(logger);

    // The sanctions request monitor must sit in front of the /api router to see
    // its requests, and a middleware a module adds in run() would land behind
    // it. So the module is constructed here and its middleware mounted now; the
    // middleware passes every request straight on until the module's run().
    const sanctionsModule = new SanctionsModule();
    app.use('/api', sanctionsModule.requestMonitor());

    // Mount API routes now that coreDatabase and the hook registry exist.
    // Routers receive the shared instances via dependency injection.
    // The sitemap lists pages through the page service, so pending, rejected,
    // and deleted pages never leak into it. The service is configured later in
    // module init; the resolver runs per request, after bootstrap completes.
    app.use('/api', createApiRouter(coreDatabase, hookRegistry, () => PageService.getInstance().listSitemapPages()));

    await initializeCoreServices(coreDatabase, clickhouse);

    // Register shared infrastructure on the service registry so modules and
    // plugins can discover them via late-binding DI instead of importing
    // concrete classes.
    serviceRegistry.register('chain-parameters', ChainParametersService.getInstance());

    // Publish the blockchain service so late-binding consumers can read
    // the latest processed block without importing the concrete singleton.
    // The core block-ticker widget's SSR data fetcher resolves this lazily
    // per request; setDependencies already ran in initializeCoreServices.
    serviceRegistry.register('blockchain', BlockchainService.getInstance());

    // Central content-type registry: one shared, process-lifetime home where
    // providers publish content types and pipelines (curation today,
    // notifications next) discover them. Constructed here as core infrastructure
    // — a peer of the service and hook registries — and published before any
    // module init so curation can resolve it when it wires its services.
    const contentRegistry = new ContentRegistry(logger);
    serviceRegistry.register(CONTENT_TYPES_SERVICE, contentRegistry);

    // Content router: the sink registry and structural Recipient List, a peer of
    // the content-type and hook registries. The classification gate is injected
    // so the deferred authorization pass swaps the policy without touching the
    // router; this slice ships the allow-all stub. Published before any module
    // init so a future sink family (curation, notifications, syndication) can
    // resolve it when wiring its services — exactly as content-types shipped
    // before its consumers.
    const contentRouter = new ContentRouter(new ClassificationGate(new AllowAllRoutingPolicy()), logger);
    serviceRegistry.register(CONTENT_ROUTER_SERVICE, contentRouter);

    // Core content service: the single entry point for every create, read,
    // update, delete, and restore of managed content. Owns the core
    // `content_items` collection, runs the `content.before*` veto hooks, and
    // holds reviewed changes in curation (resolved lazily — curation inits
    // later). Published before module init so pages can register `core:page`.
    // Translations of managed content run here too, and a translation change
    // asks the localization snapshot to rebuild. Resolved at call time: the
    // localization service is configured further down, and translation
    // changes only arrive through requests after startup.
    ContentService.setDependencies(
        coreDatabase,
        hookRegistry,
        serviceRegistry,
        logger,
        () => LocalizationService.getInstance().invalidate()
    );
    const contentService = ContentService.getInstance();
    await contentService.ensureIndexes();
    serviceRegistry.register(CONTENT_SERVICE, contentService);
    // The translation AI tools wait for the `'ai-tools'` registry, which the
    // AI tools module publishes later, so they subscribe rather than register now.
    registerContentAiTools(serviceRegistry, contentService.translations(), logger);

    // Register the internal publish sink — a credential-free `publish`-kind
    // destination so the curation destination picker has a real, selectable
    // outlet immediately; external publish sinks (a Twitter, a Telegram) register
    // later through the identical IContentSink contract. It "publishes" by writing
    // a durable record and emitting an admin WebSocket signal rather than calling
    // a third party, keeping the picker → select → deliver → record arc
    // demonstrable without any external credentials.
    contentRouter.register(
        createInternalPublishSink(
            coreDatabase,
            logger,
            (event, payload) => WebSocketService.getInstance().emit({ event, payload })
        ),
        'core'
    );

    // Transaction-detail lookup: a lazily-populated, permanent cache that fills
    // misses from the injected provider. Dependencies are injected here rather
    // than self-instantiated so the provider stays swappable.
    TransactionDetailService.setDependencies(coreDatabase, TronGridClient.getInstance());
    const transactionDetailService = TransactionDetailService.getInstance();
    await transactionDetailService.ensureIndexes();
    serviceRegistry.register('transaction-details', transactionDetailService);

    // Live node reads: accounts, delegations, full history, old blocks,
    // contract events, contracts, and read-only calls, through the same
    // TronGrid client, so they share its keys, queue, and retries.
    BlockchainNodeService.setDependencies(TronGridClient.getInstance());
    const blockchainNodeService = BlockchainNodeService.getInstance();
    serviceRegistry.register('blockchain-node', blockchainNodeService);

    // Expose the node reads and the transaction lookup to AI agents as
    // read-only, rate-limited core tools. Watches for the 'ai-tools' registry
    // rather than resolving it once, since it is published later in startup.
    registerNodeAiTools(serviceRegistry, blockchainNodeService, transactionDetailService);

    // The chain query tools read the ClickHouse `tron` database as the
    // `ai-agent` account. They resolve that account, address tags, and price
    // history from the registry on each call, because those modules publish
    // their services later in startup.
    registerChainQueryAiTools(serviceRegistry);

    // Menu module next (others need menuService)
    const menuModule = new MenuModule();
    await menuModule.init({ database: coreDatabase, serviceRegistry, app });
    const menuService = menuModule.getMenuService();

    const cacheService = new CacheService(getRedisClient(), coreDatabase);

    const sharedDeps = { database: coreDatabase, cacheService, menuService, serviceRegistry, hookRegistry, app };

    const logsModule = new LogsModule();
    const markdownModule = new MarkdownModule();
    const pagesModule = new PagesModule();
    const widgetsModule = new WidgetsModule();
    const identityModule = new IdentityModule();
    const trafficModule = new TrafficModule();
    const accountHistoryModule = new AccountHistoryModule();
    const priceHistoryModule = new PriceHistoryModule();
    const providersModule = new ProvidersModule();
    const valuationModule = new ValuationModule();
    const addressTagsModule = new AddressTagsModule();
    const toolsModule = new ToolsModule();
    const notificationsModule = new NotificationsModule();
    const curationModule = new CurationModule();
    const syndicationModule = new SyndicationModule();
    const aiToolsModule = new AiToolsModule();
    const schedulerModule = new SchedulerModule();

    await logsModule.init({ pinoLogger, database: coreDatabase, app, serviceRegistry });
    // Markdown inits before pages, which renders its bodies through the shared
    // renderer. Pages receives it directly because the module publishes it on
    // the registry as `'markdown'` only in run(), for plugins.
    await markdownModule.init({ serviceRegistry });
    // Translated CMS pages appear in the localization snapshot, so a change to
    // a page asks for a rebuild. Resolved at call time: the localization
    // service is configured further down, and these changes only arrive
    // through requests after startup.
    await pagesModule.init({
        ...sharedDeps,
        contentService,
        markdownRenderer: markdownModule.getRenderer(),
        onLocalizedRoutesChanged: () => LocalizationService.getInstance().invalidate()
    });
    await widgetsModule.init({ ...sharedDeps, systemConfig: SystemConfigService.getInstance() });
    await schedulerModule.init({ database: coreDatabase, menuService, app });
    const schedulerService = schedulerModule.getSchedulerService();
    // Identity also receives Redis for the sign-in rate-limit counters, so
    // those limits survive a backend restart, and the WebSocket service so it
    // can drop a user's sockets when their session ends or their groups change.
    // The rule for which apps may register with the OAuth server belongs to
    // the MCP module, which is the only reason the OAuth server exists. The
    // MCP module initializes after identity, so the rule is built here and
    // passed in. It logs under the MCP module's name, so refused apps appear
    // on the Logs tab of /system/mcp.
    const mcpClientAdmission = new McpClientAdmissionPolicy(MCP_ALLOWED_CLIENT_HOSTS, logger.child({ module: 'mcp' }));
    await identityModule.init({
        ...sharedDeps,
        redis,
        socketDisconnector: WebSocketService.getInstance(),
        oauthClientAdmission: mcpClientAdmission
    });
    // Consent initializes before traffic because traffic's page-view endpoint
    // asks it, per request, whether the visitor allowed the analytics cookie.
    const consentModule = new ConsentModule();
    await consentModule.init({ database: coreDatabase, serviceRegistry, menuService, app });
    await trafficModule.init({ ...sharedDeps, scheduler: schedulerService, clickhouse, consent: consentModule.getConsentService() });
    // Sanctions publishes 'sanctions' for plugins to ask per request; nothing
    // in core depends on it at init, so its position here is not significant.
    // Its request monitor hashes visitor network ranges with the traffic
    // module's salt, so no new secret is needed.
    await sanctionsModule.init({
        database: coreDatabase,
        serviceRegistry,
        menuService,
        app,
        redis,
        sourceHashSalt: env.TRAFFIC_IP_HASH_SALT || env.SESSION_SECRET || ''
    });
    // Account-history: pull-based per-account transaction backfill into ClickHouse.
    // Receives the scheduler service (for its bounded ingestion job) and clickhouse
    // (its store); no-ops ingestion when clickhouse is absent. Independent of block sync.
    await accountHistoryModule.init({ ...sharedDeps, scheduler: schedulerService, clickhouse });
    // Price-history: scheduled local daily USD price series into ClickHouse, the
    // data layer portfolio valuation reads from, routed across the configured
    // price vendors. No-ops ingestion when clickhouse is absent. Inits before the
    // valuation engine that consumes it. Providers must init before price-history:
    // it declares the vendors in the registry and wires the config service and
    // vendor client singletons the price adapters read from.
    await providersModule.init({ database: coreDatabase, app });
    await priceHistoryModule.init({
        database: coreDatabase,
        clickhouse,
        scheduler: schedulerService,
        serviceRegistry,
        providerRegistry: providersModule.getRegistry(),
        app,
        menuService
    });
    // Valuation: joins account-history, price-history, and the caller's wallet set
    // into portfolio summaries. Owns no storage; resolves its data services lazily
    // from the registry, so it only needs the registry at init.
    await valuationModule.init({ serviceRegistry, app });
    // Address-tags: central CRUD authority for text tags on TRON wallet
    // addresses, published as 'address-tags'. Owns its own Mongo collection;
    // no cross-module init ordering constraints. The scheduler drives its
    // sanctions/freeze ingestion jobs (nullable, so ENABLE_SCHEDULER=false
    // switches all ingestion off).
    await addressTagsModule.init({ database: coreDatabase, serviceRegistry, menuService, app, scheduler: schedulerService });
    // Address explorer: the signed-in /a/<address> page. Its chain reads reuse
    // the chain query tools' queries under the page's own ClickHouse account,
    // so visitors and AI agents never spend each other's limits. The reader
    // resolves that account, tags, and prices from the registry per request,
    // so it can be built before those modules publish.
    const addressExplorerModule = new AddressExplorerModule();
    await addressExplorerModule.init({
        reader: createAddressActivityReader(serviceRegistry, ADDRESS_EXPLORER_ACCOUNT_ID),
        app
    });
    // Localization: languages, per-route publishing, and translations. Inert
    // until an administrator enables a language and publishes a route in it.
    // The two listers are resolved per call: CMS pages and menu entries change
    // at runtime, and plugins are discovered after module init.
    const localizationModule = new LocalizationModule();
    await localizationModule.init({
        database: coreDatabase,
        serviceRegistry,
        menuService,
        app,
        listKnownPaths: async () => {
            const pages = await PageService.getInstance().listSitemapPages();
            const menuUrls = menuService.getTree('main').all
                .map(node => node.url)
                .filter((url): url is string => typeof url === 'string' && url.startsWith('/'));
            return [...pages.map(page => page.slug), ...menuUrls];
        },
        listKnownNamespaces: () => [
            'core',
            ...PluginManagerService.getInstance().getAllManifests().map(manifest => manifest.id)
        ],
        // Managed content, such as a CMS page, opts into a language by having
        // a published translation in it; its addresses join the snapshot's
        // routes, whatever module or plugin owns the content.
        listContentRoutes: () => contentService.translations().listLocalizedRoutes()
    });
    // Tools receives the page bootstrap service for its Bootstrap tab, which
    // creates the module's CMS pages for review (plugins reach the same service
    // as 'page-bootstrap'), and the widgets service to register its calculators
    // as embeddable widgets. Both modules finished init() above.
    // The scheduler drives the staking rewards refresh (nullable, so
    // ENABLE_SCHEDULER=false switches it off). The counterparty check's chain
    // reads run as their own ClickHouse account, like the address explorer's,
    // and its TronScan flags come from the providers module, which finished
    // init() above. The fees paid check is public, so it reads as a third
    // account of its own, and a signed-out caller's ClickHouse quota key is a
    // hash of their network range. The hash uses the salt the traffic module
    // and the MCP endpoint use, so no IP address reaches ClickHouse's query log.
    const feesPaidCallerKeyer = new AnonymousCallerKeyer(env.TRAFFIC_IP_HASH_SALT || env.SESSION_SECRET || '');
    await toolsModule.init({
        ...sharedDeps,
        pageBootstrap: pagesModule.getPageBootstrapService(),
        widgetsService: widgetsModule.getWidgetsService(),
        scheduler: schedulerService,
        counterpartyChainReader: createCounterpartyChainReader(serviceRegistry, COUNTERPARTY_CHECK_ACCOUNT_ID),
        counterpartySecuritySource: new TronScanCounterpartySecuritySource(TronScanClient.getInstance(), ProviderConfigService.getInstance()),
        feesPaidChainReader: createFeesPaidChainReader(serviceRegistry, FEES_PAID_ACCOUNT_ID),
        anonymousQuotaKey: ip => `anon:${feesPaidCallerKeyer.keyFor(ip)}`
    });
    // Notifications module: builds the category/channel registries, preference,
    // policy, and audit stores. Inits before ai-tools so its run() (which
    // publishes `'notifications'`) precedes ai-tools' run() that registers a
    // category and fires scheduled-prompt notifications through it.
    await notificationsModule.init(sharedDeps);
    // Curation owns the central human-review queue and publishes `'curation'`.
    // Inits after notifications (its run() fires curation-hold toasts through the
    // `'notifications'` service) and before ai-tools, whose governor watches
    // `'curation'` to verify tool `curationTypeId` bindings.
    await curationModule.init(sharedDeps);
    // Syndication owns durable publish delivery (the transactional outbox + relay)
    // and publishes `'syndication'`. Curation enqueues approved publish legs into
    // it instead of delivering inline best-effort; it resolves the service lazily
    // at decide-time, so init order relative to curation does not matter. Receives
    // the scheduler service so its relay job can register.
    await syndicationModule.init({ database: coreDatabase, serviceRegistry, hookRegistry, scheduler: schedulerService, app });
    // ClickHouse accounts: server-enforced ClickHouse users (such as the AI
    // agent's read-only account) with admin-tuned limits and an audit trail.
    // Separate from the ClickHouse module because it needs the scheduler for
    // its usage rollup, which exists only after the ClickHouse module inits.
    // The ClickHouse service is passed twice: as the shared connection, and
    // through its narrow account-connector surface.
    const clickHouseAccountsModule = new ClickHouseAccountsModule();
    await clickHouseAccountsModule.init({
        database: coreDatabase,
        clickhouse,
        connector: clickhouse,
        scheduler: schedulerService,
        serviceRegistry,
        app
    });
    // The ai-tools module owns the built-in dynamic prompt variables (lifted out
    // of trp-ai-assistant), so it needs the core services those resolvers read.
    // All are singletons wired by initializeCoreServices() above; the resolvers
    // call them lazily at variable-expansion time.
    //
    // One scrubber, built from this deployment's own secret values, serves
    // both the audit trail (ai-tools) and the MCP results a group asks to have
    // scrubbed, so the two cannot apply different rules.
    const secretScrubber = new SecretScrubber(collectDeploymentSecrets(env, process.env));
    await aiToolsModule.init({
        ...sharedDeps,
        secretScrubber,
        scheduler: schedulerService,
        // Durable queue+worker for hook-bound saved prompts: the hook
        // subscription enqueues, the worker runs the prompt off the hook's
        // commit path. Injected as a factory because the BullMQ constructor
        // opens a Redis connection eagerly, which tests must avoid.
        hookQueueFactory: (processor) => new QueueService('ai-tools:hook-prompts', processor),
        blockchainService: BlockchainService.getInstance(),
        observerRegistry: BlockchainObserverService.getInstance(),
        chainParameters: ChainParametersService.getInstance(),
        usdtParameters: UsdtParametersService.getInstance(),
        systemConfig: SystemConfigService.getInstance()
    });

    // The MCP endpoint is the protected resource; identity is its OAuth
    // server and ai-tools its governor, so it initializes after both. Its
    // URLs come from identity so the audience it checks is exactly the one
    // the token issuer writes.
    const mcpModule = new McpModule();
    const oauthConfig = identityModule.getOAuthServerConfig();
    await mcpModule.init({
        database: coreDatabase,
        app,
        menuService,
        governor: aiToolsModule.getGovernor(),
        toolRegistry: aiToolsModule.getRegistry(),
        tokenVerifier: identityModule.getAccessTokenVerifier(),
        connectedApps: identityModule.getConnectedAppsService(),
        userGroups: identityModule.getUserGroupService(),
        hookRegistry,
        secretScrubber,
        resolveEndUser: createAccountEndUserResolver(() => identityModule.getAccountDirectoryService()),
        accountDirectory: identityModule.getAccountDirectoryService(),
        // Optional: without ClickHouse, MCP calls are simply not counted.
        clickhouse,
        // The same salt the traffic module hashes visitor addresses with, so
        // no new secret is needed. SESSION_SECRET is enforced in production.
        anonymousKeySalt: env.TRAFFIC_IP_HASH_SALT || env.SESSION_SECRET || '',
        // For the admin notification sent when a group's daily call pool runs out.
        serviceRegistry,
        endpoint: {
            resourceUrl: oauthConfig.mcpResourceUrl,
            resourceMetadataUrl: oauthConfig.mcpResourceMetadataUrl,
            serverCardUrl: oauthConfig.mcpServerCardUrl,
            legacyServerCardUrl: oauthConfig.mcpLegacyServerCardUrl,
            ardManifestUrl: oauthConfig.ardManifestUrl,
            aiCatalogUrl: oauthConfig.aiCatalogUrl,
            issuer: oauthConfig.issuer,
            siteHost: oauthConfig.siteHost
        }
    });

    return {
        app,
        server,
        pinoLogger,
        coreDatabase,
        menuService,
        serviceRegistry,
        hookRegistry,
        contentRegistry,
        contentRouter,
        modules: {
            database: databaseModule,
            clickhouse: clickHouseModule,
            clickhouseAccounts: clickHouseAccountsModule,
            menu: menuModule,
            logs: logsModule,
            markdown: markdownModule,
            pages: pagesModule,
            widgets: widgetsModule,
            identity: identityModule,
            traffic: trafficModule,
            accountHistory: accountHistoryModule,
            priceHistory: priceHistoryModule,
            providers: providersModule,
            valuation: valuationModule,
            addressTags: addressTagsModule,
            addressExplorer: addressExplorerModule,
            localization: localizationModule,
            consent: consentModule,
            sanctions: sanctionsModule,
            tools: toolsModule,
            notifications: notificationsModule,
            curation: curationModule,
            syndication: syndicationModule,
            aiTools: aiToolsModule,
            mcp: mcpModule,
            scheduler: schedulerModule,
        },
    };
}

/**
 * Run Phase: Mount routes, register menus, start background tasks.
 *
 * Only called after all init() phases complete successfully. At this point:
 *
 * - All services exist and are fully configured
 * - Cross-component dependencies are resolved (e.g., menuService available)
 * - Safe to mount HTTP routes and register menu items
 *
 * Run order within this phase is flexible—components should not depend on
 * other components' run() completing first.
 *
 * @param ctx - Bootstrap context from init phase containing all components
 */
async function bootstrapRun(ctx: BootstrapContext): Promise<void> {
    const { modules, menuService, hookRegistry, contentRegistry, contentRouter, serviceRegistry, app } = ctx;

    await modules.database.run();
    await modules.clickhouse.run();
    await modules.menu.run();
    await modules.logs.run();
    await modules.markdown.run();
    await modules.pages.run();
    await modules.widgets.run();
    // Traffic runs before identity so its `/api/admin/users/{analytics,traffic}`
    // routers register before identity's `/api/admin/users` account-directory
    // catch-all — the catch-all's `/:id` matcher must not shadow those
    // more-specific prefixes.
    await modules.traffic.run();
    await modules.identity.run();
    await modules.tools.run();
    // Notifications runs after identity (so `'user-groups'` is published for
    // audience resolution) and before ai-tools (which registers a category and
    // fires scheduled-prompt run notifications through the `'notifications'`
    // service published here).
    await modules.notifications.run();
    // Curation runs after notifications (so the `'notifications'` service exists
    // for its curation-hold toast) and before ai-tools (so `'curation'` is
    // published when the governor's registry watch wires the binding resolver).
    await modules.curation.run();
    // Syndication runs after curation (curation enqueues into the `'syndication'`
    // service it publishes here) and before scheduler (which runs last and starts
    // ticking), so the relay job is registered before the scheduler activates.
    await modules.syndication.run();
    await modules.aiTools.run();
    // MCP runs after identity (the `user-groups` data it seeds the MCP group
    // into is ready) and after ai-tools (so the built-in tools are registered
    // before its first request).
    await modules.mcp.run();
    // Account-history runs before scheduler (which runs last and starts ticking),
    // so its `account-history:ingest` job is registered before the scheduler activates.
    await modules.accountHistory.run();
    await modules.providers.run();
    // Price-history runs before scheduler (which runs last and starts ticking), so
    // its backfill/forward-sync jobs are registered before the scheduler activates.
    await modules.priceHistory.run();
    // Valuation publishes `'valuation'`; runs after the services it consumes are
    // published, though it also resolves them lazily at call time.
    await modules.valuation.run();
    // Address-tags publishes 'address-tags' and mounts its gated routers; no
    // ordering constraint beyond menu having run (menu runs early above).
    await modules.addressTags.run();
    // Address explorer mounts its login-gated router; no ordering constraint.
    await modules.addressExplorer.run();
    // Localization publishes 'localization' and mounts its public and admin
    // routers; no ordering constraint beyond menu having run.
    await modules.localization.run();
    // Consent publishes 'consent' and mounts its public and admin routers; no
    // ordering constraint beyond menu having run. Traffic already holds its
    // service from init, so it does not need consent to have run first.
    await modules.consent.run();
    // Sanctions publishes 'sanctions' and mounts its admin router; it runs
    // before plugins load, so a plugin's init() can already resolve it.
    await modules.sanctions.run();
    // ClickHouse accounts runs before scheduler (which runs last and starts
    // ticking), so its usage rollup job is registered before the scheduler activates.
    await modules.clickhouseAccounts.run();
    await modules.scheduler.run();

    // Mount the hook-system introspection endpoint. The route is
    // intentionally read-only: it serves the registry's snapshot for
    // the bird's-eye admin UI. Plugins do not interact with this
    // endpoint — they reach the same registry through the per-plugin
    // facade exposed on `context.hooks`.
    const hooksController = new HooksController(hookRegistry);
    app.use('/api/admin/system/hooks', requireAdmin, createHooksAdminRouter(hooksController));
    logger.info('Hook introspection router mounted at /api/admin/system/hooks');

    // Content-type introspection: the read-only aggregate view over the central
    // content registry, the analog of the hooks timeline. The controller joins
    // the curation binding lazily per request.
    const contentTypesController = new ContentTypesController(contentRegistry, serviceRegistry);
    app.use('/api/admin/system/content-types', requireAdmin, createContentTypesAdminRouter(contentTypesController));
    logger.info('Content-type introspection router mounted at /api/admin/system/content-types');

    // Content-router introspection: the read-only view over the sink registry —
    // every sink's accepts/reach, plus the gate's admitted set and structural
    // candidates for an operator-supplied classification. The analog of the
    // content-types and hooks timelines.
    const contentRouterController = new ContentRouterController(contentRouter);
    app.use('/api/admin/system/content-router', requireAdmin, createContentRouterAdminRouter(contentRouterController));
    logger.info('Content-router introspection router mounted at /api/admin/system/content-router');

    // Content translations: the editor's reads and writes, AI suggestions, and
    // their settings, for every translatable managed content type.
    // Suggestions run as background jobs; initialize() closes the jobs the
    // previous process left running, so it must finish before the routes mount.
    const contentTranslations = ContentService.getInstance().translations();
    const contentTranslationsLogger = logger.child({ module: 'content-translations' });
    const suggestionJobs = new ContentTranslationSuggestionJobs(ctx.coreDatabase, contentTranslations, contentTranslationsLogger);
    await suggestionJobs.initialize();
    const contentTranslationsController = new ContentTranslationsController(
        contentTranslations,
        suggestionJobs,
        contentTranslationsLogger
    );
    app.use(
        '/api/admin/content',
        createAdminRateLimiter('content-admin'),
        requireAdmin,
        createContentTranslationsAdminRouter(contentTranslationsController)
    );
    logger.info('Content translation admin router mounted at /api/admin/content');

    // Mount the public SSR hook endpoints. The frontend SSR layer POSTs
    // to /api/ssr/* once per page render with the request context; each
    // controller invokes its respective hook (headFragments,
    // htmlAttributes) and returns the aggregated payload. No admin gate
    // — the consumer is the application's own server-side renderer.
    const ssrFragmentsController = new SsrHeadFragmentsController(hookRegistry, logger);
    const ssrHtmlAttributesController = new SsrHtmlAttributesController(hookRegistry, logger);
    app.use('/api/ssr', createSsrRouter(ssrFragmentsController, ssrHtmlAttributesController));
    logger.info('SSR hook routers mounted at /api/ssr');

    await registerTemporaryMenuItems(menuService);
    logger.info({}, 'All modules initialized');
}

// ─────────────────────────────────────────────────────────────────────────────
// Legacy Components (awaiting two-phase migration)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Initialize legacy singleton services awaiting two-phase migration.
 *
 * These core infrastructure services predate the init/run pattern and use
 * single-call initialization. They should eventually be refactored into
 * proper modules with separate init() and run() phases.
 *
 * @param coreDatabase - Database service instance for services that need persistence
 * @param clickhouse - The ClickHouse service, or undefined when the deployment has
 *                     none. Handed to block sync so it can keep the chain data copy
 *                     in ClickHouse; without it sync runs exactly as before.
 * @throws If chain parameters or USDT parameters fail to initialize
 * @todo Migrate these services to the two-phase lifecycle pattern
 */
async function initializeCoreServices(coreDatabase: IDatabaseService, clickhouse?: IClickHouseService): Promise<void> {
    BlockchainObserverService.initialize(logger.child({ module: 'blockchain-observer' }));
    SystemConfigService.initialize(logger.child({ module: 'system-config' }), coreDatabase);
    await applyStoredEmitBufferSettings();

    // Inject the database before any BlockchainService.getInstance(). The ai-tools
    // module resolves the singleton during bootstrapInit() to back its built-in
    // blockchain prompt variables — earlier than the scheduler core-jobs and plugin
    // loader that otherwise perform this injection. The constructor calls
    // getDatabase() immediately, so without this the first getInstance() throws and
    // the app never boots. setDependencies is idempotent (registerModel is a
    // Map.set), so the later calls remain harmless.
    BlockchainService.setDependencies(coreDatabase, { clickhouse });
    await realignFetchHeight();

    // Both startup fetches go through the shared TronGrid client, so they use the
    // configured API keys and retry a passing 429 instead of failing bootstrap.
    const tronGrid = TronGridClient.getInstance();

    // Chain parameters: inject database, fetch from TronGrid first (populates DB), then warm cache
    ChainParametersService.setDependencies(coreDatabase);
    const chainParamsFetcher = new ChainParametersFetcher(tronGrid, logger, coreDatabase);
    await chainParamsFetcher.fetch();
    if (!await ChainParametersService.getInstance().init()) {
        throw new Error('Chain parameters service failed to initialize');
    }

    // USDT parameters: inject database, fetch from TronGrid first (populates DB), then warm cache
    UsdtParametersService.setDependencies(coreDatabase);
    const usdtParamsFetcher = new UsdtParametersFetcher(tronGrid, logger, coreDatabase);
    await usdtParamsFetcher.fetch();
    if (!await UsdtParametersService.getInstance().init()) {
        throw new Error('USDT parameters service failed to initialize');
    }
}

/**
 * Rewind the fetch height to whatever the previous process actually wrote.
 *
 * Blocks are fetched and parsed ahead of the clock and held in an in-memory
 * buffer until their slot arrives, and only then written. A process that stops
 * loses that buffer, so the recorded fetch height can sit above blocks that
 * never reached MongoDB. Left alone, the next forward walk would start above
 * them and leave a permanent hole.
 *
 * A failure here is logged rather than thrown. The consequence of skipping it is
 * a gap the backfill scan will find anyway on a later tick, which is a far
 * better outcome than a backend that refuses to boot.
 */
async function realignFetchHeight(): Promise<void> {
    try {
        const rewound = await BlockchainService.getInstance().resetFetchHeightToCursor();

        if (rewound > 0) {
            logger.info({ rewound }, 'Rewound the fetch height to the last written block; those blocks will be fetched again');
        }
    } catch (error) {
        logger.warn(
            { error },
            'Could not realign the fetch height; the backfill scan will find any gap the lost buffer left'
        );
    }
}

/**
 * Hand the stored emit-buffer settings to the block emitter at startup.
 *
 * The five settings that shape the block feed's playout buffer live on the
 * system config document, so the emitter has to be told about them once per
 * process before its first block arrives. This runs immediately after the
 * config service is available and deliberately does not touch
 * `BlockEmitter.getInstance()`: building the emitter reaches for the WebSocket
 * server, which is not ready this early, so the settings are stashed and picked
 * up when the first block builds it for real.
 *
 * A failure here is logged rather than thrown. If the config document cannot be
 * read, the emitter falls back to the same defaults the database would have
 * given it, and a feed running on default pacing is a far better outcome than a
 * backend that refuses to boot.
 */
async function applyStoredEmitBufferSettings(): Promise<void> {
    try {
        const config = await SystemConfigService.getInstance().getConfig();
        BlockEmitter.configure(config);
    } catch (error) {
        logger.warn(
            { error },
            'Could not read stored emit buffer settings; the block feed will use built-in defaults'
        );
    }
}

/**
 * Register system monitoring menu items not yet migrated to modules.
 *
 * Temporary registration for the consolidated System admin page that has
 * not yet been promoted to a dedicated module. Each module should register
 * its own menu items in its run() phase.
 *
 * The "Overview" entry sits at order 5 so it surfaces as the first child of
 * the System container; it consolidates the former Config, Blockchain,
 * WebSockets, and Database pages into one /system/system route.
 *
 * @param menuService - Menu service instance for registering navigation items
 * @todo Remove this function once the consolidated page becomes a proper module
 */
async function registerTemporaryMenuItems(menuService: IMenuService): Promise<void> {
    const items = [
        { label: 'Overview', url: '/system/system', icon: 'SlidersHorizontal', order: 5 },
        { label: 'Hooks', url: '/system/hooks', icon: 'Network', order: 45 },
        { label: 'Content Types', url: '/system/content-types', icon: 'Boxes', order: 46 },
        { label: 'Content Router', url: '/system/content-router', icon: 'Split', order: 47 },
        // Logs (30), Scheduler (35) registered by their modules
        // Pages (40) registered by PagesModule
        // Files (42) registered by trp-files plugin
        // Markets (50) registered by resource-markets plugin
        // Plugins (65) link + per-plugin settings entries (70+) registered by registerPluginsAdminMenu
        // All admin items live under the System container; requiresAdmin is auto-applied
    ];

    for (const item of items) {
        await menuService.create({
            namespace: 'main',
            label: item.label,
            url: item.url,
            icon: item.icon,
            order: item.order,
            parent: MAIN_SYSTEM_CONTAINER_ID,
            enabled: true
        });
    }

    // In-page submenu tabs for the consolidated System page (the menu Submenu
    // Pattern). These live in the dedicated 'system' namespace, not under the
    // System container, so each node sets requiresAdmin itself. Registered here
    // for now since the page is not yet a module.
    //
    // 'Pipeline' is the default tab: block ingestion is what operators come to
    // this page to check, so its health banner and heights sit above the fold
    // instead of below the Server console. 'Server' holds the droplet,
    // container, Redis, and process readings. 'Schedules' and 'Logs' are scoped
    // to the blockchain jobs and the `tronrelic:blockchain` log service, so an
    // operator diagnosing sync does not have to leave the page.
    // Configuration, WebSockets, MongoDB, and ClickHouse each own a tab. Because
    // a panel only mounts while its tab is active, its fetches fire on arrival
    // rather than on page load.
    const systemTabs = [
        { label: 'Pipeline', tab: 'pipeline', icon: 'Activity', order: 0 },
        { label: 'Server', tab: 'server', icon: 'Server', order: 1 },
        { label: 'Configuration', tab: 'config', icon: 'Settings', order: 2 },
        { label: 'Schedules', tab: 'schedules', icon: 'CalendarClock', order: 3 },
        { label: 'Logs', tab: 'logs', icon: 'ScrollText', order: 4 },
        { label: 'WebSockets', tab: 'websockets', icon: 'Radio', order: 5 },
        { label: 'MongoDB', tab: 'mongo', icon: 'Database', order: 6 },
        { label: 'ClickHouse', tab: 'clickhouse', icon: 'Table2', order: 7 }
    ];
    for (const tab of systemTabs) {
        await menuService.create({
            namespace: 'system',
            label: tab.label,
            url: `/system/system?tab=${tab.tab}`,
            icon: tab.icon,
            order: tab.order,
            parent: null,
            enabled: true,
            requiresAdmin: true
        });
    }
}

/**
 * Register plugin admin settings entries directly under the System container and keep them
 * synced to enabled plugins.
 *
 * A plain "Plugins" link to the /system/plugins management table is also registered so the
 * install/enable/disable surface stays reachable.
 *
 * Each enabled plugin that declares a `manifest.adminUrl` — the same value the cog icon uses
 * on the plugin management page — gets one menu node. The list stays current with plugin
 * state by subscribing to PluginManagerService lifecycle events; any enable or disable
 * triggers a diff-based reconciliation that creates missing nodes, updates nodes whose
 * label/icon/order have drifted, and removes nodes for plugins that are no longer enabled.
 *
 * Because the plugin entries now share the System container with core and module nodes, the
 * reconciler must never delete a non-plugin sibling. It scopes deletion to "plugin
 * territory" — the admin URLs across ALL discovered plugins (enabled or not) reported by
 * getAllManifests() — so a disabled plugin's stale node is pruned while Hooks, Pages,
 * Markets, and the Plugins management link are left untouched.
 *
 * Must run after loadPlugins so PluginMetadataService.setDependencies() has been called
 * and the initial reconciliation can enumerate plugins activated during bootstrap.
 * Bootstrap-time activation bypasses PluginManagerService and therefore emits no
 * plugin:enabled events — the initial sync compensates. Event subscriptions here only
 * handle runtime toggles via the admin UI, which go through PluginManagerService.
 *
 * @param menuService - Menu service for creating/updating/deleting menu nodes
 */
async function registerPluginsAdminMenu(menuService: IMenuService): Promise<void> {
    // A plain link to the plugin management table. No longer a dropdown parent — the
    // per-plugin settings entries are registered as direct System children below.
    await menuService.create({
        namespace: 'main',
        label: 'Plugins',
        url: '/system/plugins',
        icon: 'Puzzle',
        order: 65,
        parent: MAIN_SYSTEM_CONTAINER_ID,
        enabled: true
    });

    // Snapshot every System container child that exists right now — the core and module
    // nodes (Overview, Hooks, Content Types, Content Router, Logs, Scheduler, Pages), any
    // plugin public nav nodes, and the Plugins link just created above. This is the
    // protected set: reconcile never updates or deletes a node whose URL is in it, so a
    // plugin whose adminUrl collides with a core /system/* URL can neither hijack a core
    // node (via update) nor delete it (via plugin territory). Captured once here — after
    // loadPlugins and registerTemporaryMenuItems have run, before any plugin admin entry
    // is reconciled — so it holds exactly the non-plugin-managed System nodes and never
    // grows to include the plugin entries the reconciler itself creates.
    const protectedUrls = new Set<string>(
        menuService.getChildren(MAIN_SYSTEM_CONTAINER_ID, 'main')
            .map(child => child.url)
            .filter((url): url is string => typeof url === 'string' && url.length > 0)
    );

    const pluginManager = PluginManagerService.getInstance();

    // Plugin settings entries sort after the fixed core/module System items (highest is the
    // Plugins management link at 65), keeping every plugin grouped at the tail of System.
    const PLUGIN_ENTRY_ORDER_BASE = 70;

    // Serialize reconciliation so bursts of lifecycle events (e.g. multiple plugins
    // enabling during bootstrap) never race on create/delete against the same container.
    let queue: Promise<void> = Promise.resolve();

    const reconcile = async (): Promise<void> => {
        const manifests = await pluginManager.getEnabledManifests();
        const eligible = manifests
            .filter((m): m is IPluginManifest & { adminUrl: string } => typeof m.adminUrl === 'string' && m.adminUrl.length > 0)
            .sort((a, b) => a.title.localeCompare(b.title));

        // Compute the desired order for every eligible plugin up front so inserting a
        // new plugin that sorts before an existing child rewrites that child's order
        // instead of colliding with it.
        const desiredChildren = eligible
            .filter(manifest => !protectedUrls.has(manifest.adminUrl))
            .map((manifest, index) => ({
                namespace: 'main' as const,
                label: manifest.title,
                url: manifest.adminUrl,
                icon: 'Settings',
                order: PLUGIN_ENTRY_ORDER_BASE + index * 10,
                parent: MAIN_SYSTEM_CONTAINER_ID,
                enabled: true
            }));
        const desiredByUrl = new Map(desiredChildren.map(child => [child.url, child]));

        // "Plugin territory": every admin URL any discovered plugin could own, enabled or
        // not. The reconciler may delete a System child only if its URL falls in this set,
        // so a disabled plugin's stale node is pruned while core and module System siblings
        // are never touched. Plugin menu nodes are memory-only, so a plugin removed from
        // disk drops out of getAllManifests() and its node simply never returns after the
        // next boot.
        const pluginTerritory = new Set(
            pluginManager.getAllManifests()
                .map(manifest => manifest.adminUrl)
                .filter((url): url is string => typeof url === 'string' && url.length > 0)
        );

        const existing: IMenuNode[] = menuService.getChildren(MAIN_SYSTEM_CONTAINER_ID, 'main');
        const existingByUrl = new Map<string, IMenuNode>();
        for (const child of existing) {
            if (!child.url) {
                continue;
            }
            // Never touch a protected core/module System node, even if an enabled plugin's
            // adminUrl or a disabled plugin's territory claims the same URL. This is what
            // stops a colliding adminUrl from deleting (or, with the desired-set filter
            // above, hijacking) Hooks, Pages, the Plugins link, and their siblings.
            if (protectedUrls.has(child.url)) {
                continue;
            }
            if (desiredByUrl.has(child.url)) {
                existingByUrl.set(child.url, child);
                continue;
            }
            if (pluginTerritory.has(child.url) && child._id) {
                await menuService.delete(child._id.toString());
            }
        }

        for (const desiredChild of desiredChildren) {
            const existingChild = existingByUrl.get(desiredChild.url);
            if (!existingChild) {
                await menuService.create(desiredChild);
                continue;
            }
            if (
                existingChild._id && (
                    existingChild.label !== desiredChild.label
                    || existingChild.icon !== desiredChild.icon
                    || existingChild.order !== desiredChild.order
                    || existingChild.enabled !== desiredChild.enabled
                )
            ) {
                await menuService.update(existingChild._id.toString(), {
                    label: desiredChild.label,
                    icon: desiredChild.icon,
                    order: desiredChild.order,
                    enabled: desiredChild.enabled
                });
            }
        }
    };

    const syncChildren = (): Promise<void> => {
        queue = queue
            .then(reconcile)
            .catch(error => {
                logger.error({ error }, 'Failed to sync plugin admin menu entries');
            });
        return queue;
    };

    pluginManager.on('plugin:enabled', () => { void syncChildren(); });
    pluginManager.on('plugin:disabled', () => { void syncChildren(); });

    // Initial sync. Typically a no-op during bootstrap (plugins load after this point),
    // but covers the case where a plugin is already enabled when this runs.
    await syncChildren();
}
