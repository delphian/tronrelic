/**
 * @fileoverview Router factory for the sanctions module's admin API.
 *
 * Admin gating and its rate limiter are applied by the module at the mount
 * site, matching the other modules. There is no public router: components
 * ask the `'sanctions'` service in the registry instead of calling over HTTP.
 */

import { Router } from 'express';
import type { SanctionsAdminController } from './sanctions-admin.controller.js';

/**
 * Build the admin router.
 *
 * @param controller - Admin handlers.
 * @returns Router exposing the settings and request-check endpoints.
 */
export function createSanctionsAdminRouter(controller: SanctionsAdminController): Router {
    const router = Router();
    router.get('/settings', controller.getSettings);
    router.patch('/settings', controller.updateSettings);
    router.get('/check', controller.checkRequest);
    return router;
}
