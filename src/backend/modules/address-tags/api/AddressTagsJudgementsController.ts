/**
 * @fileoverview Admin HTTP layer for the address judgement ledger.
 *
 * Backs the Judgements tab on `/system/address-tags`, where an admin reads an
 * address's ledger and appends a judgement of their own. Mounted inside the
 * module's admin router, so `requireAdmin` already gates every route. There is
 * no route that edits or deletes an entry, because the ledger has no such
 * operation.
 */

import type { Request, Response } from 'express';
import type { IAddressTagJudgementInput, ISystemLogService } from '@/types';
import { actorFromAdminRequest } from '../../../services/content-actor.js';
import { AddressTagJudgementInputError } from '../services/AddressTagJudgementLedger.js';
import type { AddressTagJudgementLedger } from '../services/AddressTagJudgementLedger.js';

/**
 * Controller exposing the ledger read and append to admins.
 */
export class AddressTagsJudgementsController {
    /**
     * @param ledger - The judgement ledger every handler delegates to.
     * @param logger - Module-scoped logger for failure diagnostics.
     */
    constructor(
        private readonly ledger: AddressTagJudgementLedger,
        private readonly logger: ISystemLogService
    ) {}

    /**
     * GET /judgements?address=&tag=&limit=&skip= — one page of an address's
     * ledger, newest first. Response is `{ page: IAddressTagJudgementPage }`.
     * Entries from rejected proposals are included and carry their outcome,
     * because this is the admin's audit view.
     */
    getJudgements = async (req: Request, res: Response): Promise<void> => {
        try {
            const page = await this.ledger.getJudgements({
                address: typeof req.query.address === 'string' ? req.query.address : '',
                tag: typeof req.query.tag === 'string' ? req.query.tag : undefined,
                includeRejected: true,
                limit: req.query.limit ? Number(req.query.limit) : undefined,
                skip: req.query.skip ? Number(req.query.skip) : undefined
            });
            res.json({ page });
        } catch (error) {
            this.fail(res, error, 'Failed to read address judgements');
        }
    };

    /**
     * POST /judgements — append a judgement written by the signed-in admin.
     * Body: `IAddressTagJudgementInput`. The author is taken from the request,
     * never the body, and is `system:service-token` for an `ADMIN_API_TOKEN`
     * request. Response is `{ judgement }` with status 201.
     */
    appendJudgement = async (req: Request, res: Response): Promise<void> => {
        try {
            const body = (req.body ?? {}) as IAddressTagJudgementInput;
            const judgement = await this.ledger.appendJudgement(body, { kind: 'admin', id: actorFromAdminRequest(req).id });
            res.status(201).json({ judgement });
        } catch (error) {
            this.fail(res, error, 'Failed to record address judgement');
        }
    };

    /**
     * Map a ledger refusal to 400 and everything else to 500.
     *
     * @param res - Response to write the failure to.
     * @param error - The thrown error.
     * @param message - Log line describing which handler failed.
     */
    private fail(res: Response, error: unknown, message: string): void {
        if (error instanceof AddressTagJudgementInputError) {
            res.status(400).json({ error: error.message });
        } else {
            this.logger.error({ error }, message);
            res.status(500).json({ error: message });
        }
    }
}
