/**
 * @fileoverview Route factory for the tools module.
 *
 * Creates an Express router with all tool endpoints. The router is mounted
 * by ToolsModule.run() using the IoC pattern. All handlers are wrapped with
 * asyncHandler to forward thrown errors to the global error handler, and
 * rate-limited to prevent abuse of unauthenticated endpoints.
 */

import { Router } from 'express';
import { asyncHandler } from '../../../api/middleware/async-handler.js';
import { createRateLimiter } from '../../../api/middleware/rate-limit.js';
import { requireLogin } from '../../../api/middleware/require-login.js';
import type { ToolsController } from './tools.controller.js';
import type { CounterpartyCheckController } from './CounterpartyCheckController.js';
import type { FeesPaidController } from './FeesPaidController.js';

/**
 * Create the tools router with all public endpoints.
 *
 * Applies per-IP rate limiting (30 requests per 60-second window) and wraps
 * all async handlers so rejected promises reach the global error middleware.
 *
 * @param controller - Initialized tools controller with all dependencies
 * @param counterparty - The counterparty check's controller
 * @param feesPaid - The fees paid check's controller
 * @returns Express router ready for mounting
 */
export function createToolsRouter(
    controller: ToolsController,
    counterparty: CounterpartyCheckController,
    feesPaid: FeesPaidController
): Router {
    const router = Router();

    const rateLimiter = createRateLimiter({
        windowSeconds: 60,
        maxRequests: 30,
        keyPrefix: 'tools'
    });

    const approvalRateLimiter = createRateLimiter({
        windowSeconds: 60,
        maxRequests: 10,
        keyPrefix: 'tools:approval'
    });

    // The origins stream is the one tool endpoint whose cost is unbounded by its
    // own request body: a signed-in caller can ask for ten wallets climbed twenty
    // hops, and each hop is two to three throttled TronGrid calls on the queue
    // live block sync shares. At the shared 30-per-minute limit one caller could
    // queue tens of thousands of provider calls and push the block feed behind,
    // so this endpoint gets a limit sized to the work it commissions rather than
    // to the work a calculator call does.
    const originsRateLimiter = createRateLimiter({
        windowSeconds: 60,
        maxRequests: 6,
        keyPrefix: 'tools:origins'
    });

    router.post('/address/convert', rateLimiter, asyncHandler(controller.convertAddress));
    router.post('/energy/estimate', rateLimiter, asyncHandler(controller.estimateEnergy));
    router.post('/stake/from-trx', rateLimiter, asyncHandler(controller.estimateStakeFromTrx));
    router.post('/stake/from-energy', rateLimiter, asyncHandler(controller.estimateStakeFromEnergy));
    router.get('/staking-rewards', rateLimiter, asyncHandler(controller.getStakingRewards));
    router.post('/signature/verify', rateLimiter, asyncHandler(controller.verifySignature));
    // The approval checker only reads public on-chain data for an address the
    // caller types in, so a linked wallet is not a prerequisite — login is the
    // bar, matching the frontend `isLoggedIn` gate in `ApprovalChecker`.
    // Rate limit before the login gate so anonymous spam is throttled before
    // it reaches Better Auth session resolution.
    router.post('/approval/check', approvalRateLimiter, requireLogin, asyncHandler(controller.checkApprovals));
    router.post('/timestamp/convert', rateLimiter, asyncHandler(controller.convertTimestamp));

    // Server-Sent Events stream for the Address Origins tool. GET (EventSource is
    // GET-only); addresses ride the query string. Access tiers are enforced inside
    // the handler from the session, so the route itself stays public — anonymous
    // callers still get a single one-hop lookup.
    router.get('/origins/stream', originsRateLimiter, asyncHandler(controller.streamAddressOrigins));

    // A signed-in counterparty check runs about seven ClickHouse reads and a
    // TronScan call, and even a signed-out one makes a TronGrid call on the
    // queue block sync shares, so it gets the tighter limit the approval
    // checker uses. Public: the handler gives a signed-out caller the reduced check.
    const counterpartyRateLimiter = createRateLimiter({
        windowSeconds: 60,
        maxRequests: 10,
        keyPrefix: 'tools:counterparty'
    });
    router.post('/counterparty/check', counterpartyRateLimiter, asyncHandler(counterparty.check));

    // The fees paid check is the one tool that lets a signed-out caller start
    // ClickHouse reads, up to three per check that misses the cache. Six a minute is
    // enough for a person checking a few wallets, and it keeps one address
    // from holding the check's ClickHouse account busy. The account's own
    // hourly quota and concurrency limit bound what gets past this.
    const feesPaidRateLimiter = createRateLimiter({
        windowSeconds: 60,
        maxRequests: 6,
        keyPrefix: 'tools:fees-paid'
    });
    router.post('/fees-paid/check', feesPaidRateLimiter, asyncHandler(feesPaid.check));

    return router;
}
