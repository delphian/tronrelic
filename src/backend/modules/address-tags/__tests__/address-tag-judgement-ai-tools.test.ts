/**
 * Unit tests for the judgement ledger's AI tools.
 *
 * They pin the promises the tools make to an agent and to an admin: the
 * classes that keep the ledger away from ordinary MCP members and ship the
 * write tool disabled, an author taken from the trusted call context rather
 * than from the model, and a proposal tool that refuses a change it should not
 * hold, such as one to a machine-source tag or one that would change nothing.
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
import { buildJudgementAiTools, JUDGEMENT_AI_TOOL_NAMES, MAX_PENDING_TAG_CHANGE_PROPOSALS } from '../buildJudgementAiTools.js';
import { AddressTagChangeProposalStore, ADDRESS_TAG_CHANGE_PROPOSALS_COLLECTION } from '../services/AddressTagChangeProposalStore.js';
import { AddressTagJudgementLedger } from '../services/AddressTagJudgementLedger.js';
import { ADDRESS_TAG_JUDGEMENTS_COLLECTION } from '../services/AddressTagJudgementStore.js';
import { TAG_CHANGE_CURATION_TYPE_ID } from '../services/createTagChangeCurationType.js';

/** A real, checksum-valid address, so the ledger's validation accepts it. */
const WALLET = 'TXFBqBbqJommqZf7BV8NNYzePh97UmJodJ';

/** Arguments for a valid proposal to add a hand-written tag. */
const PROPOSAL_INPUT = {
    address: WALLET,
    tag: 'exchange:hot-wallet',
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
        currentTags = [];
        curation = { hold: vi.fn(async () => ({ id: 'curation-1', status: 'pending' })) };
        const built = buildJudgementAiTools({
            ledger: new AddressTagJudgementLedger({ database, logger }),
            proposals,
            tags: { getTagsByAddresses: vi.fn(async () => currentTags) } as unknown as IAddressTagService,
            getCuration: () => curation as unknown as ICurationService | undefined,
            logger
        });
        tools = Object.fromEntries(built.map((tool) => [tool.name, tool]));
    });

    it('are classified so the ledger stays admin-only and the write tool ships disabled', () => {
        // The MCP endpoint offers ordinary members only tools that read, are
        // reversible, and are not secret. Each judgement tool fails at least
        // one of those, which is what keeps the ledger from ordinary members.
        // The record tool is irreversible, which makes the registry ship it
        // disabled until an admin turns it on.
        expect(Object.keys(tools).sort()).toEqual(Object.values(JUDGEMENT_AI_TOOL_NAMES).sort());
        expect(tools[JUDGEMENT_AI_TOOL_NAMES.getJudgements].capability).toMatchObject({ sideEffect: 'read', sensitivity: 'secret', surfacesUntrustedContent: true });
        expect(tools[JUDGEMENT_AI_TOOL_NAMES.recordJudgement].capability).toMatchObject({ sideEffect: 'write', reversible: false });
        expect(tools[JUDGEMENT_AI_TOOL_NAMES.proposeChange].capability).toMatchObject({
            sideEffect: 'write',
            forcesCuratorReview: true,
            curationTypeId: TAG_CHANGE_CURATION_TYPE_ID
        });
    });

    it('records the author from the call context, never from the model, and falls back for an unattended run', async () => {
        const signedIn = await call(
            JUDGEMENT_AI_TOOL_NAMES.recordJudgement,
            { address: WALLET, decision: 'note', reasoning: 'Named on a deposit page.', confidence: 'medium', author: { kind: 'admin', id: 'forged' } },
            { userId: 'user-7' },
            { triggerPath: 'mcp' }
        );
        const unattended = await call(
            JUDGEMENT_AI_TOOL_NAMES.recordJudgement,
            { address: WALLET, decision: 'note', reasoning: 'Still named there.', confidence: 'medium' },
            undefined,
            { triggerPath: 'scheduled' }
        );

        expect(signedIn).toMatchObject({ success: true, judgement: { author: { kind: 'agent', id: 'user-7', trigger: 'mcp' } } });
        expect(unattended).toMatchObject({ success: true, judgement: { author: { kind: 'agent', id: 'system:ai-agent', trigger: 'scheduled' } } });
    });

    it('returns a refused entry as an input error the model can correct from', async () => {
        const result = await call(
            JUDGEMENT_AI_TOOL_NAMES.recordJudgement,
            { address: WALLET, decision: 'assert', reasoning: 'Looks like an exchange.', confidence: 'low' }
        );
        expect(result).toMatchObject({ success: false, errorKind: 'input' });
        expect(String(result.error)).toContain('at least one tag');
    });

    it('reads the ledger with each entry marked standing or superseded', async () => {
        const first = await call(
            JUDGEMENT_AI_TOOL_NAMES.recordJudgement,
            { address: WALLET, tags: ['exchange'], decision: 'assert', reasoning: 'Deposit sweeps.', confidence: 'medium' }
        );
        await call(
            JUDGEMENT_AI_TOOL_NAMES.recordJudgement,
            { address: WALLET, tags: ['exchange'], decision: 'withdraw', reasoning: 'The sweeps go to a payment processor.', confidence: 'high', supersedes: [first.judgement.id] }
        );

        const result = await call(JUDGEMENT_AI_TOOL_NAMES.getJudgements, { address: WALLET });
        expect(result).toMatchObject({ success: true, total: 2, returned: 2, hasMore: false });
        const judgements = result.judgements as Array<{ id: string; standing: boolean; supersededBy?: string[] }>;
        expect(judgements.find((judgement) => judgement.id === first.judgement.id)).toMatchObject({ standing: false, supersededBy: [expect.any(String)] });
        expect(judgements.filter((judgement) => judgement.standing)).toHaveLength(1);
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
            tag: 'exchange:hot-wallet',
            action: 'add',
            status: 'proposed',
            judgement: { decision: 'assert', tags: ['exchange:hot-wallet'] },
            proposer: { kind: 'agent', id: 'user-7', trigger: 'interactive' }
        });
        expect(database.getCollectionData(ADDRESS_TAG_JUDGEMENTS_COLLECTION)).toHaveLength(0);
    });

    it.each([
        ['a machine-source tag', { ...PROPOSAL_INPUT, tag: 'ofac:sdn' }, [] as IAddressTag[], /reserved/],
        ['adding a tag the address already carries by hand', PROPOSAL_INPUT, [manualTag('exchange:hot-wallet')], /already carries/],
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
        for (let index = 0; index < MAX_PENDING_TAG_CHANGE_PROPOSALS; index += 1) {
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
