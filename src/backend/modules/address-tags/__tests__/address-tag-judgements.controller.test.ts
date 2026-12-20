/**
 * Unit tests for the admin HTTP layer of the judgement ledger.
 *
 * They pin that an admin's entry is attributed from the authenticated request
 * and never from the request body, and that a refused entry comes back as a
 * 400 with the ledger's message, which the Judgements tab shows the admin.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Request, Response } from 'express';
import type { ISystemLogService } from '@/types';
import { createMockDatabaseService } from '../../../tests/vitest/mocks/database-service.js';
import { SERVICE_TOKEN_ACTOR_ID } from '../../../services/content-actor.js';
import { AddressTagsJudgementsController } from '../api/AddressTagsJudgementsController.js';
import { AddressTagJudgementLedger } from '../services/AddressTagJudgementLedger.js';

/** A real, checksum-valid address, so the ledger's validation accepts it. */
const WALLET = 'TXFBqBbqJommqZf7BV8NNYzePh97UmJodJ';

/** A response double that records the status and JSON body it was given. */
function createResponse() {
    const res = {
        statusCode: 200,
        body: undefined as unknown,
        status: vi.fn((code: number) => {
            res.statusCode = code;
            return res;
        }),
        json: vi.fn((payload: unknown) => {
            res.body = payload;
            return res;
        })
    };
    return res;
}

describe('AddressTagsJudgementsController', () => {
    let controller: AddressTagsJudgementsController;

    beforeEach(() => {
        const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as ISystemLogService;
        controller = new AddressTagsJudgementsController(new AddressTagJudgementLedger({ database: createMockDatabaseService(), logger }), logger);
    });

    it('attributes an entry to the signed-in admin, ignoring an author in the body', async () => {
        const res = createResponse();
        const req = {
            adminVia: 'user',
            userId: 'user-1',
            body: { address: WALLET, decision: 'note', reasoning: 'Named on a deposit page.', confidence: 'medium', author: { kind: 'agent', id: 'forged' } }
        } as unknown as Request;

        await controller.appendJudgement(req, res as unknown as Response);

        expect(res.statusCode).toBe(201);
        expect(res.body).toMatchObject({ judgement: { author: { kind: 'admin', id: 'user-1' } } });
    });

    it('attributes an entry made with the service token to the service token', async () => {
        const res = createResponse();
        const req = {
            adminVia: 'token',
            body: { address: WALLET, decision: 'note', reasoning: 'Seen in a script.', confidence: 'low' }
        } as unknown as Request;

        await controller.appendJudgement(req, res as unknown as Response);

        expect(res.body).toMatchObject({ judgement: { author: { kind: 'admin', id: SERVICE_TOKEN_ACTOR_ID } } });
    });

    it('answers a refused entry with 400 and the reason', async () => {
        const res = createResponse();
        const req = { adminVia: 'user', userId: 'user-1', body: { address: WALLET, decision: 'assert', reasoning: 'x', confidence: 'low' } } as unknown as Request;

        await controller.appendJudgement(req, res as unknown as Response);

        expect(res.statusCode).toBe(400);
        expect(String((res.body as { error: string }).error)).toContain('at least one tag');
    });

    it('reads a page of the ledger from the query string', async () => {
        const append = createResponse();
        await controller.appendJudgement(
            { adminVia: 'user', userId: 'user-1', body: { address: WALLET, decision: 'note', reasoning: 'First.', confidence: 'low' } } as unknown as Request,
            append as unknown as Response
        );
        const res = createResponse();

        await controller.getJudgements({ query: { address: WALLET, limit: '10' } } as unknown as Request, res as unknown as Response);

        expect(res.body).toMatchObject({ page: { address: WALLET, total: 1, supersededBy: {} } });
    });
});
