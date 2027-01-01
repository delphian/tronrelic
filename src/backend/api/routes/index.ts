import { Router } from 'express';
import type { IDatabaseService, IHookRegistry } from '@/types';
import { blockchainRouter } from './blockchain.router.js';
import { transactionsRouter } from './transactions.router.js';
import { transactionRouter } from './transaction.router.js';
import { inflowsRouter } from './inflows.router.js';
import { outflowsRouter } from './outflows.router.js';
import { energyRouter } from './energy.router.js';
import { liveRouter } from './live.router.js';
import { tokensRouter } from './tokens.router.js';
import { systemRouter } from './system.router.js';
import { configRouter } from './config.router.js';
import { chainParametersRouter } from './chain-parameters.router.js';
import { ChainParametersService } from '../../modules/chain-parameters/index.js';
import { usdtParametersRouter } from './usdt-parameters.router.js';
import { UsdtTransferCostHistory } from '../../modules/usdt-parameters/UsdtTransferCostHistory.js';
import { widgetRouter } from './widget.router.js';
import { sitemapRouter } from './sitemap.router.js';
import type { SitemapPageLister } from './sitemap.router.js';
import pluginsRouter from './plugins.routes.js';
import pluginManagementRouter from './plugin-management.routes.js';
import { PluginApiService } from '../../services/plugin-api.service.js';

/**
 * Create the main API router with all route handlers.
 *
 * Routers that require database access receive the shared coreDatabase instance
 * via dependency injection. This ensures all routers use the same DatabaseService
 * instance with a unified model registry.
 *
 * @param database - Shared database service instance from bootstrap
 * @param hookRegistry - Shared hook registry, forwarded to routers that invoke
 *   core seams (the sitemap router fires `http.sitemapEntries`).
 * @param listSitemapPages - Lists the CMS pages a visitor can reach, forwarded
 *   to the sitemap router so page visibility is decided by the page service
 *   (and through it the core content service) rather than by a raw query.
 * @returns Express router with all API routes mounted
 */
export function createApiRouter(
  database: IDatabaseService,
  hookRegistry: IHookRegistry,
  listSitemapPages: SitemapPageLister
) {
  const router = Router();

  // Routers without database dependency
  router.use('/config', configRouter());
  router.use('/chain-parameters', chainParametersRouter(ChainParametersService.getInstance()));
  router.use('/blockchain', blockchainRouter());
  router.use('/energy', energyRouter());
  router.use('/widgets', widgetRouter());
  router.use('/plugins', pluginsRouter);
  router.use('/plugin-management', pluginManagementRouter);

  // Routers with database dependency - inject shared instance
  router.use('/transactions', transactionsRouter(database));
  router.use('/transaction', transactionRouter(database));
  router.use('/inflows', inflowsRouter(database));
  router.use('/outflows', outflowsRouter(database));
  // Tools routes mounted by ToolsModule via IoC pattern
  router.use('/live', liveRouter(database));
  router.use('/tokens', tokensRouter(database));
  router.use('/admin/system', systemRouter(database));
  router.use('/usdt-parameters', usdtParametersRouter(new UsdtTransferCostHistory(database)));
  router.use('/sitemap-data',sitemapRouter(hookRegistry, listSitemapPages));

  // Note: Menu, Pages, and Database (migrations) routers are mounted directly
  // by their respective modules in bootstrap (apps/backend/src/index.ts) to follow
  // the IModule pattern with proper dependency injection and lifecycle management

  // Mount plugin API routes (dynamic plugins)
  const pluginApiService = PluginApiService.getInstance();
  router.use('/plugins', pluginApiService.getRouter());

  return router;
}
