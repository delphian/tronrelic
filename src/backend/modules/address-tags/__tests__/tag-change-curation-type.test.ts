/**
 * Unit tests for the `address-tags:tag-change` curation type.
 *
 * They pin what a curator's decision on an agent's proposed tag change does:
 * an approval applies the change as the curator, both outcomes write the
 * agent's reasoning into the address's judgement ledger exactly once, and a
 * commit that curation repeats after a failure finishes the work instead of
 * doing it twice or leaving it half done.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { IAddressTagManualExpiry, IAddressTagService, ISystemLogService } from '@/types';
import { createMockDatabaseService } from '../../../tests/vitest/mocks/database-service.js';
import { SERVICE_TOKEN_ACTOR_ID } from '../../../services/content-actor.js';
import { AddressTagChangeProposalStore } from '../services/AddressTagChangeProposalStore.js';
import { AddressTagJudgementLedger } from '../services/AddressTagJudgementLedger.js';
import { ADDRESS_TAG_JUDGEMENTS_COLLECTION } from '../services/AddressTagJudgementStore.js';
import { createTagChangeCurationType, TAG_CHANGE_CURATION_TYPE_ID } from '../services/createTagChangeCurationType.js';

/** A real, checksum-valid address, so the ledger's validation accepts it. */
const WALLET = 'TXFBqBbqJommqZf7BV8NNYzePh97UmJodJ';

const CURATOR = 'curator-1';

describe('tag-change curation type', () => {
    let database: ReturnType<typeof createMockDatabaseService>;
    let proposals: AddressTagChangeProposalStore;
    let ledger: AddressTagJudgementLedger;
    let tags: { createTags: ReturnType<typeof vi.fn>; deleteTags: ReturnType<typeof vi.fn> };
    let logger: { info: ReturnType<typeof vi.fn>; warn: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> };
    let type: ReturnType<typeof createTagChangeCurationType>;

    /**
     * Store a proposal the way the propose tool would.
     *
     * @param action - Whether the agent asked to add or remove the tag.
     * @param expiry - When the added tag should expire, for the expiry tests.
     * @returns The stored proposal's id.
     */
    async function propose(action: 'add' | 'remove' = 'add', expiry?: IAddressTagManualExpiry): Promise<string> {
        const stored = await proposals.insert({
            address: WALLET,
            tag: 'exchange',
            action,
            ...(expiry ? { expiry } : {}),
            judgement: {
                address: WALLET,
                tags: ['exchange'],
                decision: action === 'add' ? 'assert' : 'withdraw',
                reasoning: 'Receives deposits from many unrelated wallets and sweeps them hourly.',
                confidence: 'medium',
                evidence: [],
                supersedes: []
            },
            proposer: { kind: 'agent', id: 'user-2', trigger: 'mcp' }
        });
        return stored.id;
    }

    /** Every judgement the ledger holds, as stored. */
    function storedJudgements(): Array<Record<string, any>> {
        return database.getCollectionData(ADDRESS_TAG_JUDGEMENTS_COLLECTION) as Array<Record<string, any>>;
    }

    beforeEach(() => {
        database = createMockDatabaseService();
        logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
        proposals = new AddressTagChangeProposalStore(database);
        ledger = new AddressTagJudgementLedger({ database, logger: logger as unknown as ISystemLogService });
        tags = { createTags: vi.fn(async () => []), deleteTags: vi.fn(async () => 1) };
        type = createTagChangeCurationType({
            proposals,
            tags: tags as unknown as IAddressTagService,
            ledger,
            logger: logger as unknown as ISystemLogService
        });
    });

    it('is a data type that never announces publication', () => {
        expect(type.typeId).toBe(TAG_CHANGE_CURATION_TYPE_ID);
        expect(type.announcesPublication).toBe(false);
        expect(type.decisionStatus).toEqual({ approved: 'approved', rejected: 'rejected' });
    });

    it('describes a proposal with its reasoning and the path to the earlier judgements, and cannot be edited', async () => {
        const proposalId = await propose();
        const descriptor = await type.describe({ proposalId });

        expect(descriptor.title).toBe(`Add tag "exchange" to ${WALLET}`);
        expect(descriptor.body).toContain('sweeps them hourly');
        expect(descriptor.editable).toBe(false);
        expect(descriptor.details).toEqual(expect.arrayContaining([
            { label: 'Earlier judgements', value: `/system/address-tags?tab=judgements&address=${WALLET}` }
        ]));

        const missing = await type.describe({ proposalId: 'missing' });
        expect(missing.title).toContain('unavailable');
    });

    it('applies an approved addition as the curator and records the reasoning with the outcome', async () => {
        const proposalId = await propose('add');
        await type.applyEdit({ proposalId }, { status: 'approved' }, { actorId: CURATOR });

        expect(tags.createTags).toHaveBeenCalledWith([{ address: WALLET, tag: 'exchange', expiresAfterDays: null }], CURATOR);
        expect(tags.deleteTags).not.toHaveBeenCalled();
        const [judgement] = storedJudgements();
        expect(judgement).toMatchObject({
            address: WALLET,
            decision: 'assert',
            author: { kind: 'agent', id: 'user-2', trigger: 'mcp' },
            proposal: { id: proposalId, action: 'add', outcome: 'approved', decidedBy: CURATOR }
        });
        expect(await proposals.get(proposalId)).toMatchObject({ status: 'approved', decidedBy: CURATOR, judgementId: judgement.id });
    });

    it('shows when the tag would expire and applies that expiry on approval', async () => {
        const observedAt = new Date(Date.now() - 24 * 60 * 60 * 1000);
        const proposalId = await propose('add', { observedAt, expiresAfterDays: 40 });
        const descriptor = await type.describe({ proposalId });
        await type.applyEdit({ proposalId }, { status: 'approved' }, { actorId: CURATOR });

        expect(descriptor.details?.find((field) => field.label === 'Expires')?.value).toContain('40 days after the newest evidence');
        expect(tags.createTags).toHaveBeenCalledWith([{ address: WALLET, tag: 'exchange', observedAt, expiresAfterDays: 40 }], CURATOR);
    });

    it('adds no tag when the proposal waited past its own expiry, and says so in the queue', async () => {
        // The service refuses an expiry in the past, which would otherwise
        // leave an approved decision stuck partway.
        const proposalId = await propose('add', { observedAt: new Date(Date.now() - 50 * 24 * 60 * 60 * 1000), expiresAfterDays: 40 });
        const descriptor = await type.describe({ proposalId });
        await type.applyEdit({ proposalId }, { status: 'approved' }, { actorId: CURATOR });

        expect(descriptor.details?.find((field) => field.label === 'Expires')?.value).toContain('approving adds no tag');
        expect(tags.createTags).not.toHaveBeenCalled();
        expect(storedJudgements()).toHaveLength(1);
        expect(storedJudgements()[0].proposal).toMatchObject({ action: 'add', outcome: 'lapsed', decidedBy: CURATOR });
    });

    it('applies an approved removal through deleteTags', async () => {
        const proposalId = await propose('remove');
        await type.applyEdit({ proposalId }, { status: 'approved' }, { actorId: CURATOR });

        expect(tags.deleteTags).toHaveBeenCalledWith([{ address: WALLET, tag: 'exchange' }], CURATOR);
        expect(tags.createTags).not.toHaveBeenCalled();
    });

    it('changes no tag on rejection but still records the reasoning, marked rejected', async () => {
        // A rejected proposal tells the next investigator the question was
        // already asked and turned down, which is what stops the same weak
        // proposal from coming back unchanged.
        const proposalId = await propose('add');
        await type.applyEdit({ proposalId }, { status: 'rejected' }, { actorId: CURATOR });

        expect(tags.createTags).not.toHaveBeenCalled();
        expect(storedJudgements()).toHaveLength(1);
        expect(storedJudgements()[0].proposal).toMatchObject({ outcome: 'rejected', decidedBy: CURATOR });
    });

    it('finishes the work when curation repeats a commit that failed partway', async () => {
        // Curation records the decision before calling applyEdit and does not
        // roll it back. Core never calls again on its own, but a repeated call
        // must still finish the work rather than skip it: the proposal is
        // already claimed by then, so the repeat recognises its own unfinished
        // decision. The failure is also logged, since nothing else records it.
        const proposalId = await propose('add');
        tags.createTags.mockRejectedValueOnce(new Error('database unavailable'));
        await expect(type.applyEdit({ proposalId }, { status: 'approved' }, { actorId: CURATOR })).rejects.toThrow('database unavailable');
        expect(storedJudgements()).toHaveLength(0);
        expect(logger.error).toHaveBeenCalledWith(
            expect.objectContaining({ proposalId, status: 'approved' }),
            expect.stringContaining('failed partway')
        );

        await type.applyEdit({ proposalId }, { status: 'approved' }, { actorId: CURATOR });
        expect(tags.createTags).toHaveBeenCalledTimes(2);
        expect(storedJudgements()).toHaveLength(1);
    });

    it('does nothing for a decision that was already fully applied, or a different later decision', async () => {
        const proposalId = await propose('add');
        await type.applyEdit({ proposalId }, { status: 'approved' }, { actorId: CURATOR });
        await type.applyEdit({ proposalId }, { status: 'approved' }, { actorId: CURATOR });
        await type.applyEdit({ proposalId }, { status: 'rejected' }, { actorId: 'curator-2' });

        expect(tags.createTags).toHaveBeenCalledTimes(1);
        expect(storedJudgements()).toHaveLength(1);
        expect(logger.warn).toHaveBeenCalledTimes(2);
    });

    it('still applies a decision on a proposal abandoned after its queue item landed', async () => {
        // A hold can fail after the queue item exists. The proposal is then
        // marked abandoned so it frees its review slot, but the item is real,
        // and a curator deciding it must not be a silent no-op.
        const proposalId = await propose('add');
        await proposals.abandon(proposalId);
        await type.applyEdit({ proposalId }, { status: 'approved' }, { actorId: CURATOR });

        expect(tags.createTags).toHaveBeenCalledWith([{ address: WALLET, tag: 'exchange', expiresAfterDays: null }], CURATOR);
        expect(storedJudgements()).toHaveLength(1);
        expect(await proposals.get(proposalId)).toMatchObject({ status: 'approved', decidedBy: CURATOR });
    });

    it('attributes a decision made with the service token to the service token', async () => {
        const proposalId = await propose('add');
        await type.applyEdit({ proposalId }, { status: 'approved' });

        expect(tags.createTags).toHaveBeenCalledWith(expect.any(Array), SERVICE_TOKEN_ACTOR_ID);
        expect(storedJudgements()[0].proposal.decidedBy).toBe(SERVICE_TOKEN_ACTOR_ID);
    });

    it('refuses an edit that is not a decision, so a curator cannot rewrite the agent\'s reasoning', async () => {
        const proposalId = await propose('add');
        await expect(type.applyEdit({ proposalId }, { body: 'rewritten' })).rejects.toThrow(/cannot be edited/);
        await expect(type.applyEdit({ proposalId }, { status: 'published' })).rejects.toThrow(/Unsupported/);
        expect(await proposals.get(proposalId)).toMatchObject({ status: 'proposed' });
    });
});
