/**
 * Unit tests for the judgement ledger's AI tools.
 *
 * They pin the promises the tools make to an agent and to an admin: the
 * classes that keep the ledger away from ordinary MCP members, propose tools
 * that hold everything for a curator, an author taken from the trusted call
 * context rather than from the model, and a refusal of any change that should
 * not be held, such as one to a machine-source tag or one that would change
 * nothing.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type {
    IAddressTag,
    IAddressTagService,
    IAiTool,
    ICurationService,
    ISystemLogService,
    IToolEndUserPrincipal,
    IToolHandlerContext
} from '@/types';
import { createMockDatabaseService } from '../../../tests/vitest/mocks/database-service.js';
import { buildJudgementAiTools, JUDGEMENT_AI_TOOL_NAMES, MAX_PENDING_PROPOSALS } from '../buildJudgementAiTools.js';
import { AddressTagChangeProposalStore, ADDRESS_TAG_CHANGE_PROPOSALS_COLLECTION } from '../services/AddressTagChangeProposalStore.js';
import { AddressTagJudgementLedger } from '../services/AddressTagJudgementLedger.js';
import { AddressTagLedgerProposalStore } from '../services/AddressTagLedgerProposalStore.js';
import { ADDRESS_TAG_JUDGEMENTS_COLLECTION } from '../services/AddressTagJudgementStore.js';
import { LEDGER_ENTRY_CURATION_TYPE_ID } from '../services/createLedgerEntryCurationType.js';
import { TAG_CHANGE_CURATION_TYPE_ID } from '../services/createTagChangeCurationType.js';

/** A real, checksum-valid address, so the ledger's validation accepts it. */
const WALLET = 'TXFBqBbqJommqZf7BV8NNYzePh97UmJodJ';

/** Arguments for a valid proposal to add a hand-written tag. */
const PROPOSAL_INPUT = {
    address: WALLET,
    tag: 'payment-processor:hot-wallet',
    action: 'add',
    reasoning: 'Sweeps deposits from thousands of wallets every hour.',
    confidence: 'high'
};

/**
 * A live hand-added tag on WALLET.
 *
 * @param tag - The tag text.
 * @returns The record the tag service would return.
 */
function manualTag(tag: string): IAddressTag {
    return { address: WALLET, tag, createdAt: new Date(), updatedAt: new Date(), manual: true, active: true, sources: [] };
}

describe('judgement AI tools', () => {
    let database: ReturnType<typeof createMockDatabaseService>;
    let proposals: AddressTagChangeProposalStore;
    let ledgerProposals: AddressTagLedgerProposalStore;
    let ledger: AddressTagJudgementLedger;
    let currentTags: IAddressTag[];
    let curation: { hold: ReturnType<typeof vi.fn> } | undefined;
    let tools: Record<string, IAiTool>;

    /**
     * Call a tool by name and read its result as the object every handler
     * here returns; the tool contract types it as unknown.
     *
     * @param name - The tool's name.
     * @param input - The model's arguments.
     * @param principal - The end user, when the call has one.
     * @param context - The run's trusted identity.
     * @returns The handler's result.
     */
    async function call(
        name: string,
        input: Record<string, unknown>,
        principal?: IToolEndUserPrincipal,
        context?: IToolHandlerContext
    ): Promise<Record<string, any>> {
        return await tools[name].handler(input, principal, context) as Record<string, any>;
    }

    beforeEach(() => {
        database = createMockDatabaseService();
        const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as ISystemLogService;
        proposals = new AddressTagChangeProposalStore(database);
        ledgerProposals = new AddressTagLedgerProposalStore(database);
        ledger = new AddressTagJudgementLedger({ database, logger });
        currentTags = [];
        curation = { hold: vi.fn(async () => ({ id: 'curation-1', status: 'pending' })) };
        const built = buildJudgementAiTools({
            ledger,
            proposals,
            ledgerProposals,
            tags: { getTagsByAddresses: vi.fn(async () => currentTags) } as unknown as IAddressTagService,
            getCuration: () => curation as unknown as ICurationService | undefined,
            logger
        });
        tools = Object.fromEntries(built.map((tool) => [tool.name, tool]));
    });

    it('are classified so the ledger stays admin-only and nothing is written without a curator', () => {
        // The MCP endpoint offers ordinary members only tools that read, are
        // reversible, and are not secret. Each judgement tool fails at least
        // one of those, which is what keeps the ledger from ordinary members.
        expect(Object.keys(tools).sort()).toEqual(Object.values(JUDGEMENT_AI_TOOL_NAMES).sort());
        expect(tools[JUDGEMENT_AI_TOOL_NAMES.getLedger].capability).toMatchObject({ sideEffect: 'read', sensitivity: 'secret', surfacesUntrustedContent: true });
        expect(tools[JUDGEMENT_AI_TOOL_NAMES.proposeLedger].capability).toMatchObject({
            sideEffect: 'write',
            forcesCuratorReview: true,
            curationTypeId: LEDGER_ENTRY_CURATION_TYPE_ID
        });
        expect(tools[JUDGEMENT_AI_TOOL_NAMES.proposeChange].capability).toMatchObject({
            sideEffect: 'write',
            forcesCuratorReview: true,
            curationTypeId: TAG_CHANGE_CURATION_TYPE_ID
        });
    });

    it('holds a proposed ledger entry for a curator, attributed from the call context and never from the model', async () => {
        const signedIn = await call(
            JUDGEMENT_AI_TOOL_NAMES.proposeLedger,
            { address: WALLET, decision: 'note', reasoning: 'Named on a deposit page.', confidence: 'medium', author: { kind: 'admin', id: 'forged' } },
            { userId: 'user-7' },
            { triggerPath: 'mcp' }
        );
        const unattended = await call(
            JUDGEMENT_AI_TOOL_NAMES.proposeLedger,
            { address: WALLET, decision: 'note', reasoning: 'Still named there.', confidence: 'medium' },
            undefined,
            { triggerPath: 'scheduled' }
        );

        expect(signedIn).toMatchObject({ success: true, pendingReview: true });
        expect(curation?.hold).toHaveBeenCalledWith({
            typeId: LEDGER_ENTRY_CURATION_TYPE_ID,
            ref: { proposalId: signedIn.proposalId },
            source: `ai-tool:${JUDGEMENT_AI_TOOL_NAMES.proposeLedger}`
        });
        expect(await ledgerProposals.get(String(signedIn.proposalId))).toMatchObject({ status: 'proposed', proposer: { kind: 'agent', id: 'user-7', trigger: 'mcp' } });
        expect(await ledgerProposals.get(String(unattended.proposalId))).toMatchObject({ proposer: { kind: 'agent', id: 'system:ai-agent', trigger: 'scheduled' } });
        expect(database.getCollectionData(ADDRESS_TAG_JUDGEMENTS_COLLECTION)).toHaveLength(0);
    });

    it('returns a refused entry as an input error the model can correct from, and holds nothing', async () => {
        const result = await call(
            JUDGEMENT_AI_TOOL_NAMES.proposeLedger,
            { address: WALLET, decision: 'assert', reasoning: 'Looks like an exchange.', confidence: 'low' }
        );
        expect(result).toMatchObject({ success: false, errorKind: 'input' });
        expect(String(result.error)).toContain('at least one tag');
        expect(curation?.hold).not.toHaveBeenCalled();
    });

    it('reads the ledger with each entry marked standing or superseded', async () => {
        const author = { kind: 'admin' as const, id: 'admin-1' };
        const first = await ledger.appendJudgement(
            { address: WALLET, tags: ['exchange'], decision: 'assert', reasoning: 'Deposit sweeps.', confidence: 'medium' },
            author
        );
        await ledger.appendJudgement(
            { address: WALLET, tags: ['exchange'], decision: 'withdraw', reasoning: 'The sweeps go to a payment processor.', confidence: 'high', supersedes: [first.id] },
            author
        );

        const result = await call(JUDGEMENT_AI_TOOL_NAMES.getLedger, { address: WALLET });
        expect(result).toMatchObject({ success: true, total: 2, returned: 2, hasMore: false });
        const entries = result.entries as Array<{ id: string; standing: boolean; supersededBy?: string[] }>;
        expect(entries.find((entry) => entry.id === first.id)).toMatchObject({ standing: false, supersededBy: [expect.any(String)] });
        expect(entries.filter((entry) => entry.standing)).toHaveLength(1);
    });

    it('returns a rejected proposal only when asked, and never as standing', async () => {
        await ledger.appendJudgement(
            { address: WALLET, tags: ['exchange'], decision: 'assert', reasoning: 'Deposit sweeps.', confidence: 'medium' },
            { kind: 'agent', id: 'user-7' },
            { id: 'proposal-1', action: 'add', outcome: 'rejected', decidedBy: 'curator-1' }
        );

        expect(await call(JUDGEMENT_AI_TOOL_NAMES.getLedger, { address: WALLET })).toMatchObject({ total: 0, entries: [] });
        expect(await call(JUDGEMENT_AI_TOOL_NAMES.getLedger, { address: WALLET, includeRejected: true })).toMatchObject({
            total: 1,
            entries: [{ standing: false, proposal: { outcome: 'rejected' } }]
        });
    });

    it('stores a proposal and holds it for a curator without writing to the ledger', async () => {
        const result = await call(JUDGEMENT_AI_TOOL_NAMES.proposeChange, PROPOSAL_INPUT, { userId: 'user-7' }, { triggerPath: 'interactive' });

        expect(result).toMatchObject({ success: true, pendingReview: true });
        expect(curation?.hold).toHaveBeenCalledWith({
            typeId: TAG_CHANGE_CURATION_TYPE_ID,
            ref: { proposalId: result.proposalId },
            source: `ai-tool:${JUDGEMENT_AI_TOOL_NAMES.proposeChange}`
        });
        expect(await proposals.get(String(result.proposalId))).toMatchObject({
            tag: 'payment-processor:hot-wallet',
            action: 'add',
            status: 'proposed',
            judgement: { decision: 'assert', tags: ['payment-processor:hot-wallet'] },
            proposer: { kind: 'agent', id: 'user-7', trigger: 'interactive' }
        });
        expect(database.getCollectionData(ADDRESS_TAG_JUDGEMENTS_COLLECTION)).toHaveLength(0);
    });

    it('proposes a market: tag, which is not reserved for the rental-markets source', async () => {
        const result = await call(JUDGEMENT_AI_TOOL_NAMES.proposeChange, { ...PROPOSAL_INPUT, tag: 'market:example:pool-wallet' });

        expect(result).toMatchObject({ success: true, pendingReview: true });
        expect(await proposals.get(String(result.proposalId))).toMatchObject({ tag: 'market:example:pool-wallet', status: 'proposed' });
    });

    it('stores a proposed expiry, and accepts a renewal only with newer evidence', async () => {
        const held = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
        const newer = new Date(Date.now() - 24 * 60 * 60 * 1000);
        currentTags = [{ ...manualTag('payment-processor:hot-wallet'), manualExpiry: { observedAt: held, expiresAfterDays: 40 } }];

        const repeated = await call(JUDGEMENT_AI_TOOL_NAMES.proposeChange, { ...PROPOSAL_INPUT, expiresAfterDays: 40, observedAt: held.toISOString() });
        const renewed = await call(JUDGEMENT_AI_TOOL_NAMES.proposeChange, { ...PROPOSAL_INPUT, expiresAfterDays: 40, observedAt: newer.toISOString() });

        expect(repeated).toMatchObject({ success: false, errorKind: 'input' });
        expect(String(repeated.error)).toContain('no newer evidence');
        expect(renewed).toMatchObject({ success: true, pendingReview: true });
        expect(await proposals.get(String(renewed.proposalId))).toMatchObject({ expiry: { observedAt: newer, expiresAfterDays: 40 } });
    });

    it.each([
        ['days with no evidence date', { expiresAfterDays: 40 }, /together/],
        ['an evidence date with no days', { observedAt: '2026-01-01T00:00:00Z' }, /together/],
        ['an unreadable evidence date', { expiresAfterDays: 40, observedAt: 'yesterday' }, /observedAt/],
        ['a part of a day', { expiresAfterDays: 1.5, observedAt: new Date().toISOString() }, /expiresAfterDays/],
        ['an expiry already in the past', { expiresAfterDays: 1, observedAt: '2020-01-01T00:00:00Z' }, /already passed/],
        ['an expiry on a removal', { action: 'remove', expiresAfterDays: 40, observedAt: new Date().toISOString() }, /only an added tag/]
    ])('refuses %s', async (_label, args, message) => {
        const result = await call(JUDGEMENT_AI_TOOL_NAMES.proposeChange, { ...PROPOSAL_INPUT, ...args });

        expect(result).toMatchObject({ success: false, errorKind: 'input' });
        expect(String(result.error)).toMatch(message);
        expect(curation?.hold).not.toHaveBeenCalled();
    });

    it.each([
        ['a machine-source tag', { ...PROPOSAL_INPUT, tag: 'ofac:sdn' }, [] as IAddressTag[], /reserved/],
        ['an exchange name, which only the scanner source writes', { ...PROPOSAL_INPUT, tag: 'exchange:binance' }, [] as IAddressTag[], /reserved/],
        ['adding a tag the address already carries by hand', PROPOSAL_INPUT, [manualTag('payment-processor:hot-wallet')], /already carries/],
        ['removing a tag the address does not carry', { ...PROPOSAL_INPUT, action: 'remove' }, [] as IAddressTag[], /no hand-added tag/],
        ['an unknown action', { ...PROPOSAL_INPUT, action: 'rename' }, [] as IAddressTag[], /action/]
    ])('refuses to propose %s', async (_label, args, existing, message) => {
        currentTags = existing;
        const result = await call(JUDGEMENT_AI_TOOL_NAMES.proposeChange, args);

        expect(result).toMatchObject({ success: false, errorKind: 'input' });
        expect(String(result.error)).toMatch(message);
        expect(curation?.hold).not.toHaveBeenCalled();
    });

    it('refuses once the queue holds the most proposals allowed', async () => {
        // A looping agent could otherwise fill the curation queue faster than
        // an admin can read it.
        for (let index = 0; index < MAX_PENDING_PROPOSALS; index += 1) {
            await proposals.insert({
                address: WALLET,
                tag: `tag-${index}`,
                action: 'add',
                judgement: { address: WALLET, decision: 'assert', tags: [`tag-${index}`], reasoning: 'x', confidence: 'low' },
                proposer: { kind: 'agent', id: 'user-7' }
            });
        }
        const result = await call(JUDGEMENT_AI_TOOL_NAMES.proposeChange, PROPOSAL_INPUT);

        expect(result).toMatchObject({ success: false, errorKind: 'input' });
        expect(String(result.error)).toContain('already waiting');
    });

    it('frees the review slot when the curation hold fails', async () => {
        // An orphan proposal, stored but held for nobody, would otherwise keep
        // one of the 20 review slots forever, so a run of hold failures would
        // block every new proposal while the curation queue sits empty.
        curation = { hold: vi.fn(async () => { throw new Error('queue insert failed'); }) };
        const result = await call(JUDGEMENT_AI_TOOL_NAMES.proposeChange, PROPOSAL_INPUT);

        expect(result).toMatchObject({ success: false, errorKind: 'failed' });
        expect(await proposals.countProposed()).toBe(0);
        expect(database.getCollectionData(ADDRESS_TAG_CHANGE_PROPOSALS_COLLECTION)).toMatchObject([
            { status: 'abandoned', decidedBy: 'system:hold-failed' }
        ]);
    });

    it('reports a failure, not an input error, when the curation service is missing', async () => {
        curation = undefined;
        const result = await call(JUDGEMENT_AI_TOOL_NAMES.proposeChange, PROPOSAL_INPUT);

        expect(result).toMatchObject({ success: false, errorKind: 'failed' });
        expect(await proposals.countProposed()).toBe(0);
    });
});
