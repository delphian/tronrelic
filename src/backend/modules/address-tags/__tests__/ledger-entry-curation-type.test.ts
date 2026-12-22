/**
 * Unit tests for the `address-tags:ledger-entry` curation type.
 *
 * They pin what stands between an agent and the permanent ledger: an entry is
 * written only when a curator approves it, exactly once, and a rejected one
 * never reaches the ledger at all.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { ISystemLogService } from '@/types';
import { createMockDatabaseService } from '../../../tests/vitest/mocks/database-service.js';
import { AddressTagJudgementLedger } from '../services/AddressTagJudgementLedger.js';
import { ADDRESS_TAG_JUDGEMENTS_COLLECTION } from '../services/AddressTagJudgementStore.js';
import { AddressTagLedgerProposalStore } from '../services/AddressTagLedgerProposalStore.js';
import { createLedgerEntryCurationType } from '../services/createLedgerEntryCurationType.js';

/** A real, checksum-valid address, so the ledger's validation accepts it. */
const WALLET = 'TXFBqBbqJommqZf7BV8NNYzePh97UmJodJ';

const CURATOR = 'curator-1';

describe('ledger-entry curation type', () => {
    let database: ReturnType<typeof createMockDatabaseService>;
    let proposals: AddressTagLedgerProposalStore;
    let ledger: AddressTagJudgementLedger;
    let logger: { info: ReturnType<typeof vi.fn>; warn: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> };
    let type: ReturnType<typeof createLedgerEntryCurationType>;
    let proposalId: string;

    /** Every judgement the ledger holds, as stored. */
    function storedJudgements(): Array<Record<string, any>> {
        return database.getCollectionData(ADDRESS_TAG_JUDGEMENTS_COLLECTION) as Array<Record<string, any>>;
    }

    beforeEach(async () => {
        database = createMockDatabaseService();
        logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
        proposals = new AddressTagLedgerProposalStore(database);
        ledger = new AddressTagJudgementLedger({ database, logger: logger as unknown as ISystemLogService });
        type = createLedgerEntryCurationType({ proposals, ledger, logger: logger as unknown as ISystemLogService });
        const stored = await proposals.insert({
            judgement: {
                address: WALLET,
                tags: ['ofac:sdn'],
                decision: 'challenge',
                reasoning: 'The listing names a different address.',
                confidence: 'medium',
                evidence: [{ kind: 'url', ref: 'https://example.com/list' }],
                supersedes: []
            },
            proposer: { kind: 'agent', id: 'user-2', trigger: 'mcp' }
        });
        proposalId = stored.id;
    });

    it('describes the entry as it would be recorded, and cannot be edited', async () => {
        const descriptor = await type.describe({ proposalId });

        expect(descriptor.title).toContain('challenge');
        expect(descriptor.body).toBe('The listing names a different address.');
        expect(descriptor.editable).toBe(false);
        expect(descriptor.details).toEqual(expect.arrayContaining([
            { label: 'Tags', value: 'ofac:sdn' },
            { label: 'Proposed by', value: 'agent user-2 via mcp' },
            { label: 'Evidence 1 (url)', value: 'https://example.com/list' }
        ]));
        await expect(type.applyEdit({ proposalId }, { body: 'rewritten' })).rejects.toThrow(/cannot be edited/);
    });

    it('writes an approved entry once, as the agent\'s, naming the curator', async () => {
        await type.applyEdit({ proposalId }, { status: 'approved' }, { actorId: CURATOR });
        await type.applyEdit({ proposalId }, { status: 'approved' }, { actorId: CURATOR });

        expect(storedJudgements()).toHaveLength(1);
        expect(storedJudgements()[0]).toMatchObject({
            address: WALLET,
            decision: 'challenge',
            author: { kind: 'agent', id: 'user-2', trigger: 'mcp' },
            proposal: { id: proposalId, action: 'record', outcome: 'approved', decidedBy: CURATOR }
        });
    });

    it('writes nothing to the ledger on rejection, and a later approval cannot revive it', async () => {
        await type.applyEdit({ proposalId }, { status: 'rejected' }, { actorId: CURATOR });
        await type.applyEdit({ proposalId }, { status: 'approved' }, { actorId: CURATOR });

        expect(storedJudgements()).toHaveLength(0);
        expect(await proposals.get(proposalId)).toMatchObject({ status: 'rejected', decidedBy: CURATOR });
    });

    it('logs an approved entry that could not be written, and finishes it when repeated', async () => {
        database.injectError(ADDRESS_TAG_JUDGEMENTS_COLLECTION, 'insertOne', new Error('database unavailable'));
        await expect(type.applyEdit({ proposalId }, { status: 'approved' }, { actorId: CURATOR })).rejects.toThrow('database unavailable');
        expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ proposalId }), expect.stringContaining('could not be recorded'));

        await type.applyEdit({ proposalId }, { status: 'approved' }, { actorId: CURATOR });
        expect(storedJudgements()).toHaveLength(1);
    });
});
