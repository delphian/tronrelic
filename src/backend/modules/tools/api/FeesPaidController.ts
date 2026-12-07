/**
 * @fileoverview HTTP handler for the fees paid check.
 *
 * The endpoint is public: it reads only chain data anyone can read, about an
 * address the caller types in. What differs by caller is whose hourly
 * ClickHouse quota pays for the read. A signed-in caller's user id is the
 * quota key. A signed-out caller's key is built from their network range by
 * a function bootstrap passes in, so no IP address is sent to ClickHouse.
 *
 * The address travels in the request body and is never logged here, because
 * a wallet address a visitor asks about says something about that visitor.
 */

import type { Request, Response } from 'express';
import { z } from 'zod';
import type { AddressExplorerErrorReason } from '@/types';
import type { AddressService } from '../services/address.service.js';
import type { FeesPaidService } from '../services/FeesPaidService.js';

/** The check request. The address may be base58 or hex; it is normalized before the check. */
const checkSchema = z.object({
    address: z.string().trim().min(34).max(44)
});

/**
 * The status code and message for each reason a chain read can fail.
 *
 * A used-up quota is 429 because waiting fixes it for that caller. The rest
 * are 503: the caller did nothing wrong and the same request may work later.
 */
const FAILURE_RESPONSES: Readonly<Record<AddressExplorerErrorReason, { status: number; error: string }>> = {
    quota: { status: 429, error: 'This connection has used its hourly allowance of fee checks. Try again within the hour.' },
    busy: { status: 503, error: 'The fee check is busy right now. Try again in a moment.' },
    'too-large': { status: 503, error: 'This wallet has too much activity to read right now. Try again in a moment.' },
    unavailable: { status: 503, error: 'Fee history is not available on this deployment right now.' },
    failed: { status: 503, error: 'The fee check could not read chain data. Try again in a moment.' }
};

/**
 * Handler for `POST /api/tools/fees-paid/check`.
 */
export class FeesPaidController {
    /**
     * @param service - Runs the check.
     * @param addressService - Validates the address and converts hex to base58.
     * @param anonymousQuotaKey - Builds a signed-out caller's quota key from the request address.
     */
    constructor(
        private readonly service: FeesPaidService,
        private readonly addressService: AddressService,
        private readonly anonymousQuotaKey: (ip: string | undefined) => string
    ) {}

    /**
     * Run one check.
     *
     * Answers 400 for an address that fails its checksum, and the status in
     * `FAILURE_RESPONSES` with the reason when the chain could not be read.
     * The answer is never stored by a browser or a proxy, since it is tied to
     * an address the caller chose.
     *
     * @param req - Body `{ address }`; the session and the request address decide the quota key.
     * @param res - Answered with `{ success, result }`, or `{ success: false, error, reason? }`.
     */
    check = async (req: Request, res: Response): Promise<void> => {
        const body = checkSchema.parse(req.body);
        const validation = this.addressService.validateAddress(body.address);
        res.setHeader('Cache-Control', 'no-store');
        if (!validation.valid || !validation.base58check) {
            res.status(400).json({ success: false, error: validation.error ?? 'Not a valid TRON address' });
        } else {
            // `attachAuthSession` runs before every router, so this is undefined
            // for a signed-out caller and carries the Better Auth user otherwise.
            const quotaKey = req.authSession?.user?.id ?? this.anonymousQuotaKey(req.ip);
            const outcome = await this.service.check(validation.base58check, quotaKey);
            if (outcome.status === 'ok') {
                res.json({ success: true, result: outcome.data });
            } else {
                const failure = FAILURE_RESPONSES[outcome.reason];
                res.status(failure.status).json({ success: false, error: failure.error, reason: outcome.reason });
            }
        }
    };
}
