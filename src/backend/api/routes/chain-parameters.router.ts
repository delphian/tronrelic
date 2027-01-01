/**
 * @fileoverview Public routes over the stored TRON chain parameters.
 *
 * The current parameters are already part of `GET /api/config/public`. This
 * router serves their history, which the energy markets page draws as graphs.
 */

import { Router } from 'express';
import type { IChainParametersService } from '@/types';
import { asyncHandler } from '../middleware/async-handler.js';

/** Days of history returned when the request names no usable number. */
const DEFAULT_HISTORY_DAYS = 30;

/**
 * Creates the chain parameters router.
 *
 * Unauthenticated, because network-wide staking totals are public chain data.
 * The service answers from one cached read, so the routes need no rate limit
 * of their own.
 *
 * @param chainParameters - Service holding the stored snapshots, passed in so
 *   a test can supply a stub.
 * @returns Express router mounted at `/api/chain-parameters`
 */
export function chainParametersRouter(chainParameters: IChainParametersService) {
    const router = Router();

    /**
     * GET /api/chain-parameters/staking-history?days=180
     *
     * Answers `{ success: true, history: IStakingHistoryPoint[] }`, one point
     * per UTC day from oldest to newest. The service limits `days` to the span
     * it keeps, so an oversized value is answered with the longest history
     * rather than refused.
     *
     * Sends `no-cache` so a page that refetches to stay current is never
     * answered from the browser's previous copy.
     */
    router.get('/staking-history', asyncHandler(async (req, res) => {
        const days = Number(req.query.days);
        const history = await chainParameters.getStakingHistory(Number.isFinite(days) && days > 0 ? days : DEFAULT_HISTORY_DAYS);
        res.set('Cache-Control', 'no-cache');
        res.json({ success: true, history });
    }));

    return router;
}
