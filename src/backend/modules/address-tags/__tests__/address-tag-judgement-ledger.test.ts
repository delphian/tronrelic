/**
 * Unit tests for the address judgement ledger.
 *
 * They pin the two properties the ledger exists for: an entry, once written,
 * cannot be changed through the module, and a later reader can tell which
 * earlier entries a new one revised. They also pin the validation that keeps
 * permanent entries usable, such as checksum-verified addresses and evidence
 * references a later reader can compare.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { IAddressTagJudgementAuthor, IAddressTagJudgementInput, IAddressTagJudgementProposal, ISystemLogService } from '@/types';
import { ADDRESS_TAG_JUDGEMENT_LIMITS } from '@/types';
import { createMockDatabaseService } from '../../../tests/vitest/mocks/database-service.js';
import { AddressTagJudgementInputError, AddressTagJudgementLedger } from '../services/AddressTagJudgementLedger.js';
import { AddressTagJudgementStore, ADDRESS_TAG_JUDGEMENTS_COLLECTION } from '../services/AddressTagJudgementStore.js';

/** Real, checksum-valid addresses, so the ledger's own validation accepts them. */
const WALLET = 'TXFBqBbqJommqZf7BV8NNYzePh97UmJodJ';
const PEER = 'TAUN6FwrnwwmaEqYcckffC7wYmbaS6cBiX';

/** A 64-character transaction hash in upper case, to check it is stored lower-cased. */
const TX_HASH = 'A1B2C3D4E5F60718293A4B5C6D7E8F90A1B2C3D4E5F60718293A4B5C6D7E8F90';

const ADMIN: IAddressTagJudgementAuthor = { kind: 'admin', id: 'user-1' };

/**
 * A valid judgement with sensible defaults.
 *
 * @param overrides - Fields that differ from a medium-confidence note on WALLET.
 * @returns The input.
 */
function input(overrides: Partial<IAddressTagJudgementInput> = {}): IAddressTagJudgementInput {
    return {
        address: WALLET,
        decision: 'note',
        reasoning: 'Seen paying rentals.',
        confidence: 'medium',
        ...overrides
    };
}

describe('AddressTagJudgementLedger', () => {
    let database: ReturnType<typeof createMockDatabaseService>;
    let ledger: AddressTagJudgementLedger;
    let clock: number;

    /**
     * Append an entry one minute after the previous one. The ledger stamps
     * entries with the current time, and two entries in the same millisecond
     * would sort by their random ids, so the ordering tests need a clock that
     * always moves forward.
     *
     * @param judgement - The entry to append.
     * @param author - Who wrote it; an admin unless the test says otherwise.
     * @param proposal - The curator's decision, when the entry came from a decided tag-change proposal.
     * @returns The stored entry.
     */
    function append(
        judgement: IAddressTagJudgementInput,
        author: IAddressTagJudgementAuthor = ADMIN,
        proposal?: IAddressTagJudgementProposal
    ) {
        clock += 60_000;
        vi.setSystemTime(clock);
        return ledger.appendJudgement(judgement, author, proposal);
    }

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
        clock = Date.parse('2026-12-01T00:00:00Z');
        database = createMockDatabaseService();
        const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as ISystemLogService;
        ledger = new AddressTagJudgementLedger({ database, logger });
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('stores an entry with its author and returns it newest first', async () => {
        const first = await append(input({ reasoning: 'first' }));
        const second = await append(input({ reasoning: 'second' }), { kind: 'agent', id: 'user-2', trigger: 'mcp' });

        const page = await ledger.getJudgements({ address: WALLET });
        expect(page.address).toBe(WALLET);
        expect(page.total).toBe(2);
        expect(page.judgements.map((judgement) => judgement.id)).toEqual([second.id, first.id]);
        expect(page.judgements[0].author).toEqual({ kind: 'agent', id: 'user-2', trigger: 'mcp' });
        expect(page.judgements[0]).not.toHaveProperty('_id');
    });

    it('marks an entry superseded by a later one, even when the later one is on another page', async () => {
        const original = await append(input({ decision: 'assert', tags: ['exchange'] }));
        const revision = await append(
            input({ decision: 'withdraw', tags: ['exchange'], reasoning: 'New deposit page names another wallet.', supersedes: [original.id] })
        );

        const olderPage = await ledger.getJudgements({ address: WALLET, limit: 1, skip: 1 });
        expect(olderPage.judgements.map((judgement) => judgement.id)).toEqual([original.id]);
        expect(olderPage.supersededBy).toEqual({ [original.id]: [revision.id] });

        const newerPage = await ledger.getJudgements({ address: WALLET, limit: 1 });
        expect(newerPage.supersededBy).toEqual({});
    });

    it('lets an approved proposal supersede an entry, but not a rejected or lapsed one', async () => {
        // A curator who rejects a proposal declined the revision it asked for.
        // The rejected reasoning belongs in the history, but if it superseded
        // the entry it named, the Judgements tab and the get tool would both
        // report that a decision nobody reversed no longer stands.
        const original = await append(input({ decision: 'assert', tags: ['exchange'] }));
        const agent: IAddressTagJudgementAuthor = { kind: 'agent', id: 'user-2', trigger: 'mcp' };
        const rejected = await append(
            input({ decision: 'withdraw', tags: ['exchange'], reasoning: 'Deposit page names another wallet.', supersedes: [original.id] }),
            agent,
            { id: 'proposal-1', action: 'remove', outcome: 'rejected', decidedBy: 'curator-1' }
        );

        const afterRejection = await ledger.getJudgements({ address: WALLET, includeRejected: true });
        expect(afterRejection.supersededBy).toEqual({});
        expect(afterRejection.judgements.find((judgement) => judgement.id === rejected.id)?.supersedes).toEqual([original.id]);

        await append(
            input({ decision: 'assert', tags: ['exchange'], reasoning: 'The deposit page still names it.', supersedes: [original.id] }),
            agent,
            { id: 'proposal-3', action: 'add', outcome: 'lapsed', decidedBy: 'curator-1' }
        );
        expect((await ledger.getJudgements({ address: WALLET })).supersededBy).toEqual({});

        const approved = await append(
            input({ decision: 'withdraw', tags: ['exchange'], reasoning: 'A second deposit page confirms it.', supersedes: [original.id] }),
            agent,
            { id: 'proposal-2', action: 'remove', outcome: 'approved', decidedBy: 'curator-1' }
        );

        const afterApproval = await ledger.getJudgements({ address: WALLET });
        expect(afterApproval.supersededBy).toEqual({ [original.id]: [approved.id] });
    });

    it('leaves rejected proposals out unless asked, and keeps an entry that retracts a claim', async () => {
        // A rejection means an admin judged the entry inappropriate. A finding
        // that a tag is false is an entry of its own and must always be read.
        const agent: IAddressTagJudgementAuthor = { kind: 'agent', id: 'user-2', trigger: 'mcp' };
        const rejected = await append(
            input({ decision: 'assert', tags: ['exchange'] }),
            agent,
            { id: 'proposal-1', action: 'add', outcome: 'rejected', decidedBy: 'curator-1' }
        );
        const retraction = await append(input({ decision: 'withdraw', tags: ['exchange'], reasoning: 'The deposit page names another wallet.' }));

        const page = await ledger.getJudgements({ address: WALLET });
        expect(page.judgements.map((judgement) => judgement.id)).toEqual([retraction.id]);
        expect(page.total).toBe(1);

        const audit = await ledger.getJudgements({ address: WALLET, includeRejected: true });
        expect(audit.judgements.map((judgement) => judgement.id).sort()).toEqual([rejected.id, retraction.id].sort());
        expect(audit.total).toBe(2);
    });

    it('narrows to entries about one exact tag', async () => {
        await append(input({ decision: 'assert', tags: ['exchange'] }));
        await append(input({ decision: 'assert', tags: ['mixer'] }));

        const page = await ledger.getJudgements({ address: WALLET, tag: 'mixer' });
        expect(page.judgements.map((judgement) => judgement.tags)).toEqual([['mixer']]);
        expect(page.total).toBe(1);
    });

    it('accepts reasoning about machine-source tags, which no person or agent can write', async () => {
        const stored = await ledger.appendJudgement(input({ decision: 'challenge', tags: ['ofac:sdn'] }), ADMIN);
        expect(stored.tags).toEqual(['ofac:sdn']);
    });

    it('normalizes evidence so two authors citing the same thing store the same reference', async () => {
        const stored = await ledger.appendJudgement(input({
            evidence: [
                { kind: 'transaction', ref: TX_HASH, note: '  paid 40 TRX  ' },
                { kind: 'address', ref: PEER },
                { kind: 'url', ref: 'https://example.test/deposit' },
                { kind: 'other', ref: 'Support chat on 2026-12-01', note: '   ' }
            ]
        }), ADMIN);

        expect(stored.evidence).toEqual([
            { kind: 'transaction', ref: TX_HASH.toLowerCase(), note: 'paid 40 TRX' },
            { kind: 'address', ref: PEER },
            { kind: 'url', ref: 'https://example.test/deposit' },
            { kind: 'other', ref: 'Support chat on 2026-12-01' }
        ]);
    });

    it('refuses a url whose encoded form passes the reference limit', async () => {
        // A tag-change proposal keeps the judgement validation returned and the
        // ledger re-checks it when the curator decides, which on an approval
        // happens after the tag write. Percent-encoding is the one
        // normalization that makes a reference longer, so a url inside the
        // limit as typed has to be refused when its encoded form is not.
        const url = `https://example.test/${'\u00e9'.repeat(100)}`;
        expect(url.length).toBeLessThanOrEqual(ADDRESS_TAG_JUDGEMENT_LIMITS.evidenceRefMaxLength);
        expect(new URL(url).toString().length).toBeGreaterThan(ADDRESS_TAG_JUDGEMENT_LIMITS.evidenceRefMaxLength);

        const error = await ledger.validateJudgement(input({ evidence: [{ kind: 'url', ref: url }] })).catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(AddressTagJudgementInputError);
        expect((error as Error).message).toMatch(/once encoded/);
    });

    it.each([
        ['an address with a bad checksum', input({ address: 'TXFBqBbqJommqZf7BV8NNYzePh97UmJodK' }), /address/],
        ['an assert with no tags', input({ decision: 'assert' }), /at least one tag/],
        ['an unknown decision', input({ decision: 'maybe' as never }), /decision/],
        ['blank reasoning', input({ reasoning: '   ' }), /reasoning/],
        ['a tag with a comma', input({ tags: ['a,b'] }), /comma/],
        ['a transaction ref that is not a hash', input({ evidence: [{ kind: 'transaction', ref: 'abc' }] }), /hash/],
        ['a script URL', input({ evidence: [{ kind: 'url', ref: 'javascript:alert(1)' }] }), /http/],
        ['a supersedes id that does not exist', input({ supersedes: ['missing'] }), /supersedes/]
    ])('refuses %s with an input error', async (_label, bad, message) => {
        const error = await append(bad).catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(AddressTagJudgementInputError);
        expect((error as Error).message).toMatch(message);
        expect(database.getCollectionData(ADDRESS_TAG_JUDGEMENTS_COLLECTION)).toHaveLength(0);
    });

    it('refuses to supersede an entry that belongs to another address', async () => {
        const elsewhere = await ledger.appendJudgement(input({ address: PEER }), ADMIN);
        await expect(ledger.appendJudgement(input({ supersedes: [elsewhere.id] }), ADMIN)).rejects.toThrow(/supersedes/);
    });

    it('validates without writing, so a held proposal is refused when it is made', async () => {
        const checked = await ledger.validateJudgement(input({ tags: [' exchange ', 'exchange'] }));
        expect(checked.tags).toEqual(['exchange']);
        expect(database.getCollectionData(ADDRESS_TAG_JUDGEMENTS_COLLECTION)).toHaveLength(0);
    });

    it('offers no way to change or remove an entry', () => {
        // The ledger is only worth reading if past reasoning cannot quietly
        // change. A method that updates or deletes an entry added to the
        // store would make that possible from inside the module, so the store's
        // surface is pinned to inserts and reads.
        const methods = Object.getOwnPropertyNames(AddressTagJudgementStore.prototype).filter((name) => name !== 'constructor').sort();
        expect(methods).toEqual(['ensureIndexes', 'findExistingIds', 'findPage', 'findSuperseding', 'insert']);
    });
});
