/**
 * @fileoverview Public routes over what a USDT transfer costs on TRON.
 */

import { Router } from 'express';
import type { UsdtTransferCostHistory } from '../../modules/usdt-parameters/UsdtTransferCostHistory.js';
import { asyncHandler } from '../middleware/async-handler.js';

/**
 * Creates the USDT parameters router.
 *
 * Unauthenticated, because the figures are public chain data. The history is
 * answered from memory, so the route needs no rate limit of its own.
 *
 * @param transferCosts - Builds the cost history, passed in so a test can
 *   supply a stub.
 * @returns Express router mounted at `/api/usdt-parameters`
 */
export function usdtParametersRouter(transferCosts: Pick<UsdtTransferCostHistory, 'read'>) {
    const router = Router();

    /**
     * GET /api/usdt-parameters/transfer-cost-history
     *
     * Answers `{ success: true, history: IUsdtTransferCostHistory }`. Sends
     * `no-cache` so a page that refetches to stay current is never answered
     * from the browser's previous copy.
     */
    router.get('/transfer-cost-history', asyncHandler(async (_req, res) => {
        const history = await transferCosts.read();
        res.set('Cache-Control', 'no-cache');
        res.json({ success: true, history });
    }));

    return router;
}
