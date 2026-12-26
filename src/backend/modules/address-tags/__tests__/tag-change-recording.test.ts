/**
 * Unit tests for the automatic record of tag changes in an address's ledger.
 *
 * The tag collection keeps only the current state, so a rename, an expiry, or
 * a delete destroys what the address was tagged as before. These tests run the
 * real tag service against the real ledger and pin that every kind of change
 * leaves an entry, that a feed repeating its list does not, and that a ledger
 * failure never undoes or blocks a tag change.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { IAddressTagJudgement } from '@/types';
import { createMockDatabaseService } from '../../../tests/vitest/mocks/database-service.js';
import { ADDRESS_TAGS_COLLECTION, AddressTagService } from '../services/address-tag.service.js';
import { AddressTagJudgementLedger } from '../services/AddressTagJudgementLedger.js';
import { ADDRESS_TAG_JUDGEMENTS_COLLECTION } from '../services/AddressTagJudgementStore.js';

/** A real, checksum-valid address. */
const WALLET = 'TXFBqBbqJommqZf7BV8NNYzePh97UmJodJ';
const DAY_MS = 24 * 60 * 60 * 1000;

describe('automatic tag change records', () => {
    let database: ReturnType<typeof createMockDatabaseService>;
    let service: AddressTagService;
    let ledger: AddressTagJudgementLedger;
    let logger: any;

    /** The recorded entries in the order they were written, which the mock collection keeps. */
    function entries(): IAddressTagJudgement[] {
        return database.getCollectionData(ADDRESS_TAG_JUDGEMENTS_COLLECTION) as unknown as IAddressTagJudgement[];
    }

    /** The kinds of change recorded so far, in order. */
    function kinds(): Array<string | undefined> {
        return entries().map((entry) => entry.change?.kind);
    }

    beforeEach(() => {
        database = createMockDatabaseService();
        logger = { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn(), child: vi.fn() };
        ledger = new AddressTagJudgementLedger({ database, logger });
        AddressTagService.resetForTests();
        AddressTagService.setDependencies({ database, logger, changeRecorder: ledger });
        service = AddressTagService.getInstance();
    });

    it('records a hand-added tag once, naming the admin', async () => {
        await service.createTags([{ address: WALLET, tag: 'exchange' }], 'admin-1');
        await service.createTags([{ address: WALLET, tag: 'exchange' }], 'admin-1');

        expect(entries()).toHaveLength(1);
        expect(entries()[0]).toMatchObject({
            address: WALLET,
            tags: ['exchange'],
            decision: 'change',
            author: { kind: 'admin', id: 'admin-1' },
            change: { kind: 'added', tag: 'exchange', claim: 'manual' }
        });
        expect(entries()[0].reasoning).toBe('Tag "exchange" added by hand; it never expires.');
    });

    it('keeps the old text of a renamed tag and finds the entry under either text', async () => {
        await service.createTags([{ address: WALLET, tag: 'exchnge' }], 'admin-1');
        await service.updateTags([{ address: WALLET, oldTag: 'exchnge', newTag: 'exchange' }], 'admin-2');

        expect(entries()[1].change).toMatchObject({ kind: 'renamed', previousTag: 'exchnge', tag: 'exchange', stillLive: false });
        const byOld = await ledger.getJudgements({ address: WALLET, tag: 'exchnge' });
        const byNew = await ledger.getJudgements({ address: WALLET, tag: 'exchange' });
        expect(byOld.total).toBe(2);
        expect(byNew.total).toBe(1);
    });

    it('reads a chain of renames made in one batch back in order, newest first', async () => {
        // Every entry of a batch has the same timestamp, so only the
        // tie-break keeps the chain from reading in a random order.
        await service.createTags([{ address: WALLET, tag: 'a' }], 'admin-1');
        await service.updateTags([
            { address: WALLET, oldTag: 'a', newTag: 'b' },
            { address: WALLET, oldTag: 'b', newTag: 'c' },
            { address: WALLET, oldTag: 'c', newTag: 'd' },
            { address: WALLET, oldTag: 'd', newTag: 'e' }
        ], 'admin-1');

        const page = await ledger.getJudgements({ address: WALLET });
        expect(page.judgements.map((entry) => entry.change?.tag)).toEqual(['e', 'd', 'c', 'b', 'a']);
    });

    it('says an old tag is still live when a rename leaves a machine claim behind', async () => {
        await service.syncSource('rental-markets', [{ address: WALLET, tag: 'market:x:operator' }], 'delta');
        await service.createTags([{ address: WALLET, tag: 'market:x:operator' }], 'admin-1');
        await service.updateTags([{ address: WALLET, oldTag: 'market:x:operator', newTag: 'market:y:operator' }], 'admin-1');

        expect(kinds()).toEqual(['added', 'added', 'renamed']);
        expect(entries()[2].change?.stillLive).toBe(true);
    });

    it('records both kinds of delete, and nothing for a pair that was not there', async () => {
        await service.createTags([{ address: WALLET, tag: 'one' }, { address: WALLET, tag: 'two' }], 'admin-1');
        await service.deleteTags([{ address: WALLET, tag: 'one' }, { address: WALLET, tag: 'absent' }], 'admin-1');
        await service.deleteTagsByTag(['two'], 'admin-2');

        expect(kinds()).toEqual(['added', 'added', 'removed', 'removed']);
        expect(entries()[3]).toMatchObject({ tags: ['two'], author: { kind: 'admin', id: 'admin-2' } });
    });

    it('records an expired hand-added tag whose own record is deleted', async () => {
        await service.createTags([{ address: WALLET, tag: 'hot-wallet', expiresAfterDays: 5 }], 'admin-1');
        await service.expireManualClaims(new Date(Date.now() + 6 * DAY_MS));

        expect(await service.getTagsByAddresses([WALLET])).toEqual([]);
        expect(entries()[1]).toMatchObject({
            tags: ['hot-wallet'],
            author: { kind: 'system', id: 'system:expiry' },
            change: { kind: 'expired', claim: 'manual', stillLive: false }
        });
    });

    it('records a changed expiry with the one it replaced', async () => {
        const observedAt = new Date();
        await service.createTags([{ address: WALLET, tag: 'hot-wallet' }], 'admin-1');
        await service.createTags([{ address: WALLET, tag: 'hot-wallet', expiresAfterDays: 5, observedAt }], 'admin-1');

        expect(entries()[1].change).toMatchObject({
            kind: 'expiry-changed',
            expiry: { observedAt, expiresAfterDays: 5 },
            previousExpiry: null
        });
    });

    it.each([
        ['saw no tag at all', true],
        ['saw the tag before it had an expiry', false]
    ])('records nothing when newer evidence landed after this request %s', async (_label, sawNothing) => {
        // Another admin's renewal can land between this request's read and its
        // write. The write then keeps the newer expiry, so an entry saying
        // this request changed it would be permanently false.
        await service.createTags([{ address: WALLET, tag: 'hot-wallet', expiresAfterDays: 30 }], 'admin-1');
        const [renewed] = structuredClone(database.getCollectionData(ADDRESS_TAGS_COLLECTION)) as any[];
        const { manualExpiry, ...withoutExpiry } = renewed;
        const real = (database.getCollection as any).getMockImplementation();
        let reads = 0;
        (database.getCollection as any).mockImplementation((name: string) => {
            const collection = real(name);
            return Object.assign(Object.create(collection), {
                find: (...args: unknown[]) => (name === ADDRESS_TAGS_COLLECTION && ++reads === 1
                    ? { sort: () => ({ toArray: async () => (sawNothing ? [] : [withoutExpiry]) }) }
                    : collection.find(...args))
            });
        });

        const observedAt = new Date(Date.now() - 2 * DAY_MS);
        const [tag] = await service.createTags([{ address: WALLET, tag: 'hot-wallet', expiresAfterDays: 5, observedAt }], 'admin-2');

        expect(tag.manualExpiry).toEqual(manualExpiry);
        expect(kinds()).toEqual(['added']);
    });

    it('records a source adding, withdrawing, and restoring a tag, but not a refresh', async () => {
        const pair = { address: WALLET, tag: 'usdt:frozen' };
        await service.syncSource('usdt-blacklist', [pair], 'delta');
        await service.syncSource('usdt-blacklist', [pair], 'delta');
        await service.syncSource('usdt-blacklist', [], 'delta', [pair, pair]);
        await service.syncSource('usdt-blacklist', [pair], 'delta');

        expect(kinds()).toEqual(['added', 'removed', 'added']);
        expect(entries()[1]).toMatchObject({
            author: { kind: 'system', id: 'usdt-blacklist' },
            change: { claim: 'usdt-blacklist', stillLive: false }
        });
    });

    it('records a source tag that ages out in the sweep', async () => {
        await service.syncSource('rental-markets', [{ address: WALLET, tag: 'market:x:treasury', expiresAfterDays: 5 }], 'delta');
        await service.expireSources(new Date(Date.now() + 6 * DAY_MS));

        expect(kinds()).toEqual(['added', 'expired']);
        expect(entries()[1].author).toEqual({ kind: 'system', id: 'system:expiry' });
    });

    it('reads back a change on an address whose checksum is wrong, and still refuses one with no entries', async () => {
        // The tag service checks an address's shape and not its checksum, so
        // an entry can be filed under text the ledger would refuse to write.
        const badChecksum = `${WALLET.slice(0, -1)}K`;
        await expect(ledger.getJudgements({ address: badChecksum })).rejects.toThrow(/checksum/);

        await service.createTags([{ address: badChecksum, tag: 'exchange' }], 'admin-1');
        expect(await ledger.getJudgements({ address: badChecksum })).toMatchObject({ address: badChecksum, total: 1 });
    });

    it('refuses a judgement that supersedes a change entry', async () => {
        // A change states what happened. Letting a judgement supersede one
        // would show a fact as no longer standing.
        await service.createTags([{ address: WALLET, tag: 'exchange' }], 'admin-1');
        await expect(ledger.appendJudgement(
            { address: WALLET, decision: 'withdraw', tags: ['exchange'], reasoning: 'Wrong wallet.', confidence: 'high', supersedes: [entries()[0].id] },
            { kind: 'admin', id: 'admin-1' }
        )).rejects.toThrow(/supersedes/);
    });

    it('does not let a person or agent write a change entry', async () => {
        await expect(ledger.validateJudgement(
            { address: WALLET, decision: 'change' as never, tags: ['exchange'], reasoning: 'Forged.', confidence: 'high' }
        )).rejects.toThrow(/decision/);
    });

    it('keeps the tag change and logs the lost record when the ledger write fails', async () => {
        vi.spyOn(ledger, 'recordChange').mockRejectedValueOnce(new Error('ledger down'));
        const stored = await service.createTags([{ address: WALLET, tag: 'exchange' }], 'admin-1');

        expect(stored).toHaveLength(1);
        expect(logger.error).toHaveBeenCalledWith(
            expect.objectContaining({ address: WALLET, change: expect.objectContaining({ kind: 'added', tag: 'exchange' }) }),
            expect.stringContaining('not recorded')
        );
    });
});
