/**
 * @fileoverview HTTP handlers for the counterparty check, public and admin.
 *
 * The public endpoint is open to everyone and branches on the session: a
 * signed-out caller gets the reduced check, a signed-in caller the full one,
 * with chain reads charged to their own user id. The server decides the tier
 * from `req.authSession`, so a caller cannot ask for more than it is given.
 * The admin handlers sit behind the admin router's gate and assume an admin.
 */

import type { Request, Response } from 'express';
import { z } from 'zod';
import type { AddressService } from '../services/address.service.js';
import type { CounterpartyCheckService } from '../services/CounterpartyCheckService.js';

/** The check request. The address may be base58 or hex; it is normalized before the check. */
const checkSchema = z.object({
    address: z.string().trim().min(34).max(44),
    direction: z.enum(['send', 'receive'])
});

/** A settings change. Unknown fields are refused so a typo does not save silently as nothing. */
const settingsSchema = z.object({
    tronScanEnabled: z.boolean().optional()
}).strict();

/**
 * Handlers for `POST /api/tools/counterparty/check` and the
 * `/api/admin/tools/counterparty-check/settings` pair.
 */
export class CounterpartyCheckController {
    /**
     * @param service - Runs the check and serves its settings.
     * @param addressService - Validates the address and converts hex to base58.
     */
    constructor(
        private readonly service: CounterpartyCheckService,
        private readonly addressService: AddressService
    ) {}

    /**
     * Run one check.
     *
     * Answers 400 for an address that fails its checksum, rather than running
     * a check on an address nobody can own.
     *
     * @param req - Body `{ address, direction }`; the session decides the tier.
     * @param res - Answered with `{ success, result }` or an error body.
     */
    check = async (req: Request, res: Response): Promise<void> => {
        const body = checkSchema.parse(req.body);
        const validation = this.addressService.validateAddress(body.address);
        if (!validation.valid || !validation.base58check) {
            res.status(400).json({ success: false, error: validation.error ?? 'Not a valid TRON address' });
        } else {
            // `attachAuthSession` runs before every router, so this is null for a
            // signed-out caller and carries the Better Auth user otherwise.
            const userId = req.authSession?.user?.id ?? null;
            const result = await this.service.check({ address: validation.base58check, direction: body.direction, userId });
            res.json({ success: true, result });
        }
    };

    /**
     * Report the settings and the TronScan vendor state for `/system/tools`.
     *
     * @param _req - Unused.
     * @param res - Answered with `{ success, status }`.
     */
    getSettings = async (_req: Request, res: Response): Promise<void> => {
        const status = await this.service.getAdminStatus();
        res.json({ success: true, status });
    };

    /**
     * Save a settings change.
     *
     * @param req - Body with the fields to change.
     * @param res - Answered with `{ success, status }` after the change.
     */
    updateSettings = async (req: Request, res: Response): Promise<void> => {
        const patch = settingsSchema.parse(req.body);
        const status = await this.service.updateSettings(patch);
        res.json({ success: true, status });
    };
}
