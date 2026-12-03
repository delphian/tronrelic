/**
 * @fileoverview Route factory for the tools module's admin endpoints.
 *
 * The router carries only the handlers. `ToolsModule.run()` mounts it at
 * `/api/admin/tools` behind the admin rate limiter and `requireAdmin`, the
 * same chain every module's admin router uses.
 */

import { Router } from 'express';
import { asyncHandler } from '../../../api/middleware/async-handler.js';
import type { ToolsAdminController } from './ToolsAdminController.js';
import type { CounterpartyCheckController } from './CounterpartyCheckController.js';

/**
 * Create the admin router for the Bootstrap and Settings tabs.
 *
 * @param controller - The admin controller holding the Bootstrap handlers.
 * @param counterparty - The counterparty check's controller, holding the settings handlers.
 * @returns A router exposing `GET /bootstrap`, `POST /bootstrap/:id`, and
 *          `GET` and `PUT /counterparty-check/settings`.
 */
export function createToolsAdminRouter(controller: ToolsAdminController, counterparty: CounterpartyCheckController): Router {
    const router = Router();

    router.get('/bootstrap', asyncHandler(controller.listBootstrapPages));
    router.post('/bootstrap/:id', asyncHandler(controller.createBootstrapPage));
    router.get('/counterparty-check/settings', asyncHandler(counterparty.getSettings));
    router.put('/counterparty-check/settings', asyncHandler(counterparty.updateSettings));

    return router;
}
