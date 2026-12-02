/**
 * @fileoverview Admin HTTP surface behind `/system/sanctions`.
 *
 * A thin wrapper by design: each handler reads the request, names the actor,
 * and delegates to the service, which owns every rule. The `requireAdmin`
 * gate and rate limiter are applied where the module mounts the router.
 */

import type { Request, Response } from 'express';
import type { IHttpRequest, ISystemLogService } from '@/types';
import { actorFromAdminRequest } from '../../../services/content-actor.js';
import type { SanctionsService } from '../services/sanctions.service.js';
import { SanctionsValidationError } from '../services/sanctions-errors.js';

/**
 * Handlers for the settings and the check of the admin's own request.
 */
export class SanctionsAdminController {
    /**
     * @param service - Settings storage and the location check.
     * @param logger - Module-scoped logger for unexpected failures.
     */
    constructor(
        private readonly service: SanctionsService,
        private readonly logger: ISystemLogService
    ) {}

    /** GET /settings — the current settings and who saved them last. */
    getSettings = async (_req: Request, res: Response): Promise<void> => {
        await this.handle(res, 'Failed to load sanctions settings', async () => {
            res.json({ settings: await this.service.getSettings() });
        });
    };

    /** PATCH /settings — change the switch, the unknown-location rule, or a list. Body: `ISanctionsSettingsPatch`. */
    updateSettings = async (req: Request, res: Response): Promise<void> => {
        await this.handle(res, 'Failed to save sanctions settings', async () => {
            const settings = await this.service.updateSettings(req.body ?? {}, actorFromAdminRequest(req).id);
            res.json({ settings });
        });
    };

    /**
     * GET /check — the decision for the admin's own request, with the country
     * and region the backend read from it. This is how an operator confirms
     * the Cloudflare region header reaches the backend.
     */
    checkRequest = async (req: Request, res: Response): Promise<void> => {
        await this.handle(res, 'Failed to check this request', async () => {
            res.json({ state: await this.service.resolveRequest(req as unknown as IHttpRequest) });
        });
    };

    /**
     * Run a handler body and translate the service's validation error into a
     * 400, so each handler states only its happy path.
     *
     * @param res - Response to write a failure to.
     * @param message - Message logged and returned for an unexpected failure.
     * @param body - The handler's work.
     */
    private async handle(res: Response, message: string, body: () => Promise<void>): Promise<void> {
        try {
            await body();
        } catch (error) {
            if (error instanceof SanctionsValidationError) {
                res.status(400).json({ error: error.message });
            } else {
                this.logger.error({ error }, message);
                res.status(500).json({ error: message });
            }
        }
    }
}
