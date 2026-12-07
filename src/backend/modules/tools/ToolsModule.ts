/**
 * @fileoverview Tools module implementation.
 *
 * Provides user-facing TRON utility tools: address conversion, energy estimation,
 * bidirectional stake calculation, signature verification, token approval checking,
 * a check of the fees a wallet paid, and timestamp/block conversion. Registers a
 * "Tools" menu category with individual entries for each tool.
 *
 * Also registers every tool as an embeddable widget, refreshes the staking
 * rewards snapshot on a schedule, and runs the `/system/tools` admin page,
 * whose Bootstrap tab lets an admin create the CMS pages this module ships for
 * curator review. Those pages are the only thing served at the tools'
 * addresses; no route in code serves any of them.
 *
 * Follows TronRelic's two-phase initialization pattern with dependency injection.
 */

import type { Express } from 'express';
import type {
    ICacheService,
    IChainParametersService,
    ICounterpartyChainReader,
    IDatabaseService,
    IEnergyRentalQuote,
    IFeesPaidChainReader,
    IHookRegistry,
    IMenuService,
    IModule,
    IModuleMetadata,
    IPageBootstrapService,
    ISchedulerService,
    IServiceRegistry,
    IWidgetsService
} from '@/types';
import { TOOLS_ADMIN_SUBMENU_NAMESPACE, TOOLS_JOB_PREFIX } from '@/types';
import { logger } from '../../lib/logger.js';
import { blockchainConfig } from '../../config/blockchain.js';
import { HOOKS } from '../../hooks/registry.js';
import { MAIN_SYSTEM_CONTAINER_ID } from '../menu/index.js';
import { requireAdmin } from '../../api/middleware/admin-auth.js';
import { createAdminRateLimiter } from '../../api/middleware/rate-limit.js';
import { TransactionModel } from '../../database/models/transaction-model.js';
import { TronGridClient } from '../blockchain/tron-grid.client.js';
import { AddressService } from './services/address.service.js';
import { CalculatorService } from './services/calculator.service.js';
import { ApprovalService } from './services/approval.service.js';
import { TimestampService } from './services/timestamp.service.js';
import { ToolsService } from './services/tools.service.js';
import { AddressOriginsService } from './services/address-origins.service.js';
import { SignatureService } from '../auth/signature.service.js';
import { ToolsController } from './api/tools.controller.js';
import { createToolsRouter } from './api/tools.router.js';
import { ToolsAdminController } from './api/ToolsAdminController.js';
import { createToolsAdminRouter } from './api/createToolsAdminRouter.js';
import { TOOLS_BOOTSTRAP_PAGES } from './services/TOOLS_BOOTSTRAP_PAGES.js';
import { TOOL_FORM_WIDGET_TYPES } from './services/TOOL_FORM_WIDGET_TYPES.js';
import { StakingRewardsService } from './services/StakingRewardsService.js';
import { createStakingRewardsWidgetType } from './services/createStakingRewardsWidgetType.js';
import { TOOL_PAGES, TOOLS_CATEGORY_PATH } from './services/TOOL_PAGES.js';
import { buildToolsSitemapEntries } from './services/buildToolsSitemapEntries.js';
import type { ICounterpartySecuritySource } from './services/ICounterpartySecuritySource.js';
import { TronGridCounterpartyAccountSource } from './services/TronGridCounterpartyAccountSource.js';
import { RegistryCounterpartyTagSource } from './services/RegistryCounterpartyTagSource.js';
import { CounterpartyCheckSettingsStore } from './services/CounterpartyCheckSettingsStore.js';
import { CounterpartySignalGrader } from './services/CounterpartySignalGrader.js';
import { CounterpartyCheckService } from './services/CounterpartyCheckService.js';
import { CounterpartyCheckController } from './api/CounterpartyCheckController.js';
import { FeesPaidService } from './services/FeesPaidService.js';
import { readLatestTrxUsdPrice } from './services/readLatestTrxUsdPrice.js';
import { createFeesPaidWidgetType } from './services/createFeesPaidWidgetType.js';
import { FeesPaidController } from './api/FeesPaidController.js';

/** Collection name for transaction lookups used by the calculator service. */
const TRANSACTIONS_COLLECTION = 'transactions';

/**
 * The `/system/tools` tabs. Settings holds the counterparty check's TronScan
 * switch. Schedules and Database surface the staking rewards refresh job and
 * the collection it writes, so an operator checking why the rewards look
 * stale stays on this page; every module with an admin page has a Logs tab.
 */
const TOOLS_ADMIN_SUBMENU_TABS: ReadonlyArray<{ label: string; tab: string; icon: string; order: number }> = [
    { label: 'Bootstrap', tab: 'bootstrap', icon: 'Sprout', order: 0 },
    { label: 'Settings', tab: 'settings', icon: 'Settings', order: 1 },
    { label: 'Schedules', tab: 'schedules', icon: 'Clock', order: 2 },
    { label: 'Database', tab: 'database', icon: 'Database', order: 3 },
    { label: 'Logs', tab: 'logs', icon: 'ScrollText', order: 4 }
];

/** Scheduler job that recomputes every Super Representative's voter reward. */
export const STAKING_REWARDS_REFRESH_JOB = `${TOOLS_JOB_PREFIX}staking-rewards-refresh`;

/**
 * Every six hours, ten minutes past the hour. Votes move slowly and a refresh
 * costs about 130 requests on the queue block sync shares, so a tighter
 * schedule would spend that queue on changes nobody could see.
 */
const STAKING_REWARDS_REFRESH_CRON = '0 10 */6 * * *';

/**
 * Tools module dependencies for initialization.
 *
 * The tools module requires database access (for energy stats aggregation),
 * cache service (for caching energy stats), menu service (for navigation),
 * service registry (for discovering ChainParametersService), and the Express
 * app (for route mounting via IoC).
 */
export interface IToolsModuleDependencies {
    /** Database service for transaction lookups and energy stat aggregation. */
    database: IDatabaseService;
    /** Cache service for caching calculator results. */
    cacheService: ICacheService;
    /** Menu service for registering the Tools navigation category. */
    menuService: IMenuService;
    /** Service registry for discovering shared services like ChainParametersService. */
    serviceRegistry: IServiceRegistry;
    /** Express application instance for mounting routers. */
    app: Express;
    /**
     * The pages module's bootstrap service, which binds the module's CMS pages
     * into the catalog the Bootstrap tab lists and creates through. Plugins
     * reach the same service as `'page-bootstrap'`.
     */
    pageBootstrap: IPageBootstrapService;
    /** The widgets service, used to register the CMS-served tools as embeddable widgets. */
    widgetsService: IWidgetsService;
    /**
     * Hook registry the module declares its pages to the sitemap through
     * (`http.sitemapEntries`), because the module owns those pages and core
     * does not list them.
     */
    hookRegistry: IHookRegistry;
    /**
     * Scheduler the staking rewards refresh registers on. Optional so tests can
     * leave it out; with none, including `ENABLE_SCHEDULER=false`, the rewards
     * snapshot is never refreshed and the calculator says so.
     */
    scheduler?: ISchedulerService | null;
    /**
     * The counterparty check's chain reads over ClickHouse, bound by bootstrap
     * to the check's own ClickHouse account. The blockchain module owns the
     * queries; the tools module only grades their results.
     */
    counterpartyChainReader: ICounterpartyChainReader;
    /**
     * TronScan's account flags and the vendor's on/off and key state, from the
     * providers module. Passed in so the tools module does not reach into the
     * providers module's singletons itself.
     */
    counterpartySecuritySource: ICounterpartySecuritySource;
    /**
     * The fees paid check's chain reads over ClickHouse, bound by bootstrap to
     * the check's own ClickHouse account. The blockchain module owns the
     * queries; the tools module only assembles their results.
     */
    feesPaidChainReader: IFeesPaidChainReader;
    /**
     * Builds the ClickHouse quota key of a signed-out caller from the request
     * address. Bootstrap passes a function that hashes the caller's network
     * range with the deployment's salt, so the tools module never sends an IP
     * address to ClickHouse and does not hold the salt.
     */
    anonymousQuotaKey: (ip: string | undefined) => string;
}

/**
 * Tools module for user-facing TRON utilities.
 *
 * Implements the IModule interface to provide:
 * - Address conversion between hex and base58check formats
 * - Energy estimation from historical transaction data
 * - Bidirectional stake calculator (TRX to energy and energy to TRX)
 * - TRON wallet signature verification
 *
 * ## Lifecycle
 *
 * ### init() phase:
 * - Stores injected dependencies
 * - Registers TransactionModel with database service
 * - Looks up IChainParametersService from the service registry
 * - Creates CalculatorService with cache, database, and chain parameters
 * - Creates SignatureService for wallet verification
 * - Creates ToolsController with both services
 * - Creates the staking rewards service, which owns the stored rewards snapshot
 * - Creates the fees paid service over the injected chain reader, and its controller
 * - Creates the bootstrap catalog and the admin controller for `/system/tools`
 * - Does NOT mount routes or register menu items
 *
 * ### run() phase:
 * - Registers "Tools" container menu node in 'main' namespace
 * - Registers child menu items for each tool
 * - Declares `/tools` to the sitemap through `http.sitemapEntries`; the tool pages are CMS pages the pages module lists
 * - Mounts tools router at /api/tools
 * - Registers the form tools in `TOOL_FORM_WIDGET_TYPES`, the staking rewards calculator, and the fees paid check as embeddable widget types
 * - Registers the staking rewards refresh job when a scheduler is present
 * - Registers the `/system/tools` menu entry and tab row, and mounts the admin router at /api/admin/tools
 */
export class ToolsModule implements IModule<IToolsModuleDependencies> {
    /** Module metadata for introspection and logging. */
    readonly metadata: IModuleMetadata = {
        id: 'tools',
        name: 'Tools',
        version: '1.7.0',
        description: 'User-facing TRON utility tools: address converter, address generator, energy estimator, stake calculator, staking rewards calculator, fees paid check, signature verifier, approval checker, counterparty check, timestamp converter'
    };

    /** Stored dependencies from init() phase. */
    private database!: IDatabaseService;
    private menuService!: IMenuService;
    private serviceRegistry!: IServiceRegistry;
    private app!: Express;
    private widgetsService!: IWidgetsService;
    private hookRegistry!: IHookRegistry;
    private scheduler: ISchedulerService | null = null;

    /** Services created during init() phase. */
    private controller!: ToolsController;
    private toolsService!: ToolsService;
    private adminController!: ToolsAdminController;
    private stakingRewardsService!: StakingRewardsService;
    private counterpartyController!: CounterpartyCheckController;
    private feesPaidService!: FeesPaidService;
    private feesPaidController!: FeesPaidController;

    /** Logger instance for this module. */
    private readonly logger = logger.child({ module: 'tools' });

    /**
     * Initialize the tools module with injected dependencies.
     *
     * Phase 1: Prepare services without activating. Creates the calculator
     * service, signature service, and controller. Resolves ChainParametersService
     * from the service registry for live network parameters. Does NOT mount routes.
     *
     * @param dependencies - All required services
     * @throws If initialization fails or ChainParametersService is not registered
     */
    async init(dependencies: IToolsModuleDependencies): Promise<void> {
        this.logger.info('Initializing tools module...');

        this.database = dependencies.database;
        this.menuService = dependencies.menuService;
        this.serviceRegistry = dependencies.serviceRegistry;
        this.app = dependencies.app;
        this.widgetsService = dependencies.widgetsService;
        this.hookRegistry = dependencies.hookRegistry;
        this.scheduler = dependencies.scheduler ?? null;

        this.database.registerModel(TRANSACTIONS_COLLECTION, TransactionModel);

        const chainParameters = dependencies.serviceRegistry.get<IChainParametersService>('chain-parameters');
        if (!chainParameters) {
            throw new Error('ChainParametersService not found on service registry. Ensure it is registered as "chain-parameters" before tools module init.');
        }

        const tronGridClient = TronGridClient.getInstance();
        const tronWeb = tronGridClient.createTronWeb();

        const addressService = new AddressService(tronWeb);
        this.toolsService = new ToolsService(addressService);

        const calculatorService = new CalculatorService(
            dependencies.cacheService,
            this.database,
            chainParameters
        );
        const signatureService = new SignatureService(tronWeb);
        const approvalService = new ApprovalService(TronGridClient.getInstance(), dependencies.cacheService);
        const timestampService = new TimestampService(TronGridClient.getInstance(), dependencies.cacheService);
        // Resolves the 'blockchain' service lazily per request, so no init-order
        // dependency on it being registered before the tools module. Takes the
        // address service to Base58Check-validate inputs before they climb.
        const addressOriginsService = new AddressOriginsService(dependencies.serviceRegistry, addressService);

        this.stakingRewardsService = new StakingRewardsService({
            source: tronGridClient,
            chainParameters,
            database: this.database,
            addressService,
            logger: this.logger,
            blockIntervalSeconds: blockchainConfig.network.blockIntervalSeconds
        });

        this.controller = new ToolsController(
            addressService, calculatorService, signatureService,
            approvalService, timestampService, addressOriginsService,
            this.stakingRewardsService
        );

        const counterpartyService = new CounterpartyCheckService({
            accounts: new TronGridCounterpartyAccountSource(tronGridClient),
            security: dependencies.counterpartySecuritySource,
            tags: new RegistryCounterpartyTagSource(dependencies.serviceRegistry, this.logger),
            chain: dependencies.counterpartyChainReader,
            settings: new CounterpartyCheckSettingsStore(this.database),
            grader: new CounterpartySignalGrader(),
            logger: this.logger
        });
        this.counterpartyController = new CounterpartyCheckController(counterpartyService, addressService);

        // The price history service and any component answering the rental
        // quote hook start after this module, so both are reached per check.
        this.feesPaidService = new FeesPaidService({
            chain: dependencies.feesPaidChainReader,
            readAccount: address => tronGridClient.getAccount(address),
            energyFromTrx: trx => chainParameters.getEnergyFromTRX(trx),
            readTrxUsd: () => readLatestTrxUsdPrice(dependencies.serviceRegistry, Date.now()),
            readRentalQuotes: context => this.hookRegistry.invoke(
                HOOKS.http.energyRentalQuotes,
                context,
                [] as ReadonlyArray<IEnergyRentalQuote>
            ),
            logger: this.logger
        });
        this.feesPaidController = new FeesPaidController(this.feesPaidService, addressService, dependencies.anonymousQuotaKey);

        const bootstrapCatalog = dependencies.pageBootstrap.createCatalog(TOOLS_BOOTSTRAP_PAGES, this.logger);
        this.adminController = new ToolsAdminController(bootstrapCatalog, this.logger);

        this.logger.info('Tools module initialized');
    }

    /**
     * Run the tools module after all modules have initialized.
     *
     * Phase 2: Register menu items and mount routes. By this point,
     * MenuService is guaranteed to be ready.
     *
     * @throws If runtime setup fails (causes application shutdown)
     */
    async run(): Promise<void> {
        this.logger.info('Running tools module...');

        this.serviceRegistry.register('tools', this.toolsService);
        this.logger.info('ToolsService registered on service registry as "tools"');

        await this.registerMenuItems();
        this.registerSitemapEntries();

        const router = createToolsRouter(this.controller, this.counterpartyController, this.feesPaidController);
        this.app.use('/api/tools', router);
        this.logger.info('Tools router mounted at /api/tools');

        this.app.use(
            '/api/admin/tools',
            createAdminRateLimiter('tools-admin'),
            requireAdmin,
            createToolsAdminRouter(this.adminController, this.counterpartyController)
        );
        this.logger.info('Tools admin router mounted at /api/admin/tools');

        for (const widgetType of TOOL_FORM_WIDGET_TYPES) {
            this.widgetsService.registerType(widgetType, this.metadata.id);
            this.logger.info({ typeId: widgetType.id }, `${widgetType.label} registered as an embeddable widget`);
        }

        const stakingRewardsWidget = createStakingRewardsWidgetType(() => this.stakingRewardsService.getSnapshot());
        this.widgetsService.registerType(stakingRewardsWidget, this.metadata.id);
        this.logger.info({ typeId: stakingRewardsWidget.id }, 'Staking rewards calculator registered as an embeddable widget');

        const feesPaidWidget = createFeesPaidWidgetType(quotaKey => this.feesPaidService.window(quotaKey), this.logger);
        this.widgetsService.registerType(feesPaidWidget, this.metadata.id);
        this.logger.info({ typeId: feesPaidWidget.id }, 'Fees paid check registered as an embeddable widget');

        await this.registerStakingRewardsRefresh();

        this.logger.info('Tools module running');
    }

    /**
     * Register the staking rewards refresh job, and start a first refresh when
     * no snapshot is stored yet so a new deployment does not wait up to six
     * hours for the calculator to show figures.
     *
     * With no scheduler nothing refreshes, which is how `ENABLE_SCHEDULER=false`
     * keeps a local backend from sending the 130 TronGrid requests. The first
     * refresh is not awaited: it takes about half a minute on the shared queue,
     * and startup must not wait on it. Its failure is logged, and the scheduled
     * run tries again.
     */
    private async registerStakingRewardsRefresh(): Promise<void> {
        if (this.scheduler) {
            // The module's logger goes with the job so the scheduler's own
            // failure entry lands on this module's Logs tab.
            this.scheduler.register(STAKING_REWARDS_REFRESH_JOB, STAKING_REWARDS_REFRESH_CRON, async () => {
                await this.stakingRewardsService.refresh();
            }, { logger: this.logger });

            const stored = await this.stakingRewardsService.getSnapshot();
            if (!stored) {
                void this.stakingRewardsService.refresh().catch(error => {
                    this.logger.error({ error }, 'First staking rewards refresh failed; the scheduled refresh will retry');
                });
            }
        } else {
            this.logger.warn('No scheduler; the staking rewards snapshot will not be refreshed');
        }
    }

    /**
     * Declare `/tools` and every tool page a route serves to the sitemap.
     *
     * The module owns these pages, so it declares them through the
     * `http.sitemapEntries` hook, the same way a plugin declares its own,
     * instead of core listing them in `sitemap.ts`. The entries come from the
     * same `TOOL_PAGES` list as the menu, so the two cannot drift apart. Tools
     * whose address belongs to a CMS page are left to the pages module, which
     * lists each published page under its current address.
     */
    private registerSitemapEntries(): void {
        const toolEntries = buildToolsSitemapEntries(TOOLS_CATEGORY_PATH, TOOL_PAGES);
        this.hookRegistry.register(
            'core',
            HOOKS.http.sitemapEntries,
            async (_ctx, entries) => [...entries, ...toolEntries]
        );
        this.logger.info({ count: toolEntries.length }, 'Registered http.sitemapEntries handler for the tool pages');
    }

    /**
     * Register the `/system/tools` entry under the System container and the
     * page's tab row as a namespaced menu.
     *
     * The tab nodes are memory-only and sit outside the System container, so
     * the container's forced `requiresAdmin` does not reach them and each node
     * sets it for itself.
     */
    private async registerAdminMenuItems(): Promise<void> {
        await this.menuService.create({
            namespace: 'main',
            label: 'Tools',
            url: '/system/tools',
            icon: 'Wrench',
            order: 60,
            parent: MAIN_SYSTEM_CONTAINER_ID,
            enabled: true
        });

        for (const tab of TOOLS_ADMIN_SUBMENU_TABS) {
            await this.menuService.create({
                namespace: TOOLS_ADMIN_SUBMENU_NAMESPACE,
                label: tab.label,
                url: `/system/tools?tab=${tab.tab}`,
                icon: tab.icon,
                order: tab.order,
                parent: null,
                enabled: true,
                requiresAdmin: true
            });
        }

        this.logger.info('Tools admin menu entry and tab row registered');
    }

    /**
     * Register the Tools menu category and child items in the main namespace.
     *
     * Creates a container node with child entries for each tool page.
     * The container URL is auto-derived as '/tools' from the label.
     * Uses memory-only persistence (persist=false default) since these entries
     * are recreated on every application boot. The auto-generated category
     * landing page renders a card grid of children at the container URL.
     */
    private async registerMenuItems(): Promise<void> {
        try {
            const container = await this.menuService.create({
                namespace: 'main',
                label: 'Tools',
                // Also the /tools landing page's meta description and subtitle,
                // so keep it a full sentence under ~160 characters.
                description: 'Free TRON tools for wallets, energy, and tokens. Convert addresses, estimate energy costs, verify signatures, check token approvals, and trace wallet origins.',
                // The /tools landing page's <title>. The label alone reads
                // "Tools", which tells a searcher nothing; keep this within
                // SEARCH_TITLE_LIMITS.budget so results pages show all of it.
                seoTitle: 'Free TRON Tools: Energy, Staking & Wallets | TronRelic',
                icon: 'Wrench',
                order: 60,
                parent: null,
                enabled: true
            });

            const parentId = container._id?.toString() ?? null;

            await Promise.all(TOOL_PAGES.map(child =>
                this.menuService.create({
                    namespace: 'main',
                    label: child.label,
                    description: child.description,
                    url: child.url,
                    icon: child.icon,
                    order: child.order,
                    section: child.section,
                    parent: parentId,
                    enabled: true
                })
            ));

            this.logger.info('Tools menu items registered in main namespace');

            await this.registerAdminMenuItems();
        } catch (error) {
            this.logger.error({ error }, 'Failed to register tools menu items');
            throw new Error(`Failed to register tools menu items: ${error instanceof Error ? error.message : 'Unknown error'}`);
        }
    }
}
