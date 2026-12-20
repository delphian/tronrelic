/**
 * @fileoverview Router factories for the address-tags HTTP surfaces.
 *
 * Guards (rate limiting, `requireAdmin`) are applied at mount
 * time by the module, mirroring the valuation/account-history convention, so
 * these factories only declare route shape. The one route-level guard, the
 * login gate on the reverse lookup, is injected by the module for the same
 * reason.
 */

import { Router } from 'express';
import type { RequestHandler } from 'express';
import type { AddressTagsUserController } from './address-tags-user.controller.js';
import type { AddressTagsAdminController } from './address-tags-admin.controller.js';
import type { AddressTagsSourcesController } from './address-tags-sources.controller.js';
import type { AddressTagsJudgementsController } from './AddressTagsJudgementsController.js';

/**
 * Build the read-only router mounted at `/api/address-tags`.
 *
 * The per-address reads are open to anyone, signed in or not, within the
 * per-IP rate limit, because a visitor about to send funds needs the sanctions
 * and freeze warnings whether or not they have an account. The reverse lookup
 * is the exception and sits behind the injected login guard: it returns every
 * address carrying the asked-for tags with no page size, so one request for
 * `usdt:frozen` reads the whole freeze set, and a per-IP request limit does
 * not bound the work inside a single request.
 *
 * @param controller - The read controller backing each route.
 * @param requireLogin - Guard the reverse lookup sits behind. Injected so this
 *        factory still only declares route shape and the module keeps
 *        ownership of the access policy.
 * @returns The configured router.
 */
export function createAddressTagsUserRouter(
    controller: AddressTagsUserController,
    requireLogin: RequestHandler
): Router {
    const router = Router();
    router.get('/by-address', controller.getByAddresses);
    router.get('/by-tag', requireLogin, controller.getByTags);
    router.get('/tags', controller.listTags);
    router.get('/suggest', controller.suggest);
    return router;
}

/**
 * Build the admin router mounted at `/api/admin/system/address-tags` for the
 * mutating surface, the management-table search, the source-operations
 * routes (status, manual runs, screening, settings), and the judgement ledger
 * (read and append only).
 *
 * @param controller - The admin controller backing the tag routes.
 * @param sourcesController - The controller backing the source-operations routes.
 * @param judgementsController - The controller backing the judgement ledger routes.
 * @returns The configured router.
 */
export function createAddressTagsAdminRouter(
    controller: AddressTagsAdminController,
    sourcesController: AddressTagsSourcesController,
    judgementsController: AddressTagsJudgementsController
): Router {
    const router = Router();
    router.get('/tags', controller.searchTags);
    router.get('/summary', controller.getSummary);
    router.get('/addresses', controller.searchAddresses);
    router.post('/tags', controller.createTags);
    router.patch('/tags', controller.updateTags);
    router.post('/tags/delete', controller.deleteTags);
    router.post('/tags/delete-by-tag', controller.deleteTagsByTag);
    router.get('/sources', sourcesController.getSources);
    router.post('/sources/:id/run', sourcesController.runSource);
    router.post('/screen', sourcesController.screen);
    router.get('/settings', sourcesController.getSettings);
    router.put('/settings', sourcesController.putSettings);
    router.get('/judgements', judgementsController.getJudgements);
    router.post('/judgements', judgementsController.appendJudgement);
    return router;
}
