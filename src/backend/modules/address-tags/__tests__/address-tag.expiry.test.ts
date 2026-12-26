/**
 * @fileoverview Unit tests for observation times and expiry on machine-source
 * tags: how `syncSource` stores an assertion's `observedAt` and
 * `expiresAfterDays`, why an old date can never move a live element backwards
 * or bring an expired tag back, and how the hourly sweep (`expireSources`)
 * withdraws elements whose newest observation is older than their expiry.
 *
 * `observedAt` means the time of the newest evidence a source has seen. These
 * tests pin that meaning, because a source that re-asserts from its own
 * stored state would otherwise make every tag look freshly observed.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createMockDatabaseService } from '../../../tests/vitest/mocks/database-service.js';
import { AddressTagService, ADDRESS_TAGS_COLLECTION } from '../services/address-tag.service.js';

const ADDRESS_A = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const ADDRESS_B = 'TEkxiTehnzSmSe2XqrBj4w32RUN966rdz8';
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Wire a fresh singleton against a fresh mock database for each test.
 *
 * @returns The service, the mock database for direct state assertions, and the logger spy.
 */
function createService() {
    const database = createMockDatabaseService();
    const logger = { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn(), child: vi.fn() } as any;
    AddressTagService.resetForTests();
    AddressTagService.setDependencies({ database, logger, changeRecorder: { recordChange: vi.fn(async () => undefined) } });
    return { service: AddressTagService.getInstance(), database, logger };
}

/**
 * Read one stored document straight out of the mock collection, so tests can
 * assert on stored provenance rather than on the service's projection.
 */
function storedDoc(database: ReturnType<typeof createMockDatabaseService>, address: string, tag: string) {
    return database.getCollectionData(ADDRESS_TAGS_COLLECTION)
        .find((doc: any) => doc.address === address && doc.tag === tag);
}

/** A date the given number of days before now. */
function daysAgo(days: number): Date {
    return new Date(Date.now() - days * DAY_MS);
}

describe('AddressTagService observation times and expiry', () => {
    let service: ReturnType<typeof createService>['service'];
    let database: ReturnType<typeof createService>['database'];
    let logger: ReturnType<typeof createService>['logger'];

    beforeEach(() => {
        ({ service, database, logger } = createService());
    });

    describe('observedAt', () => {
        it('stores the assertion\'s own date rather than the time of the write', async () => {
            const seen = daysAgo(3);
            await service.syncSource('rental-markets', [{ address: ADDRESS_A, tag: 'market:x:treasury', observedAt: seen }], 'delta');
            expect(storedDoc(database, ADDRESS_A, 'market:x:treasury').sources[0].observedAt.getTime()).toBe(seen.getTime());
        });

        it('uses the time of the write when the assertion carries no date, as a fetched feed does', async () => {
            const before = Date.now();
            await service.syncSource('ofac-sdn', [{ address: ADDRESS_A, tag: 'ofac:sdn' }], 'delta');
            expect(storedDoc(database, ADDRESS_A, 'ofac:sdn').sources[0].observedAt.getTime()).toBeGreaterThanOrEqual(before);
        });

        it('keeps the newer date on a live element when older evidence arrives', async () => {
            const newer = daysAgo(1);
            await service.syncSource('rental-markets', [{ address: ADDRESS_A, tag: 'market:x:treasury', observedAt: newer }], 'delta');
            const result = await service.syncSource('rental-markets', [{ address: ADDRESS_A, tag: 'market:x:treasury', observedAt: daysAgo(5) }], 'delta');
            expect(result.refreshed).toBe(1);
            expect(storedDoc(database, ADDRESS_A, 'market:x:treasury').sources[0].observedAt.getTime()).toBe(newer.getTime());
        });

        it('keeps the newest date when one batch repeats a pair with an older date last', async () => {
            const newer = daysAgo(1);
            await service.syncSource('rental-markets', [
                { address: ADDRESS_A, tag: 'market:x:treasury', observedAt: newer, expiresAfterDays: 3 },
                { address: ADDRESS_A, tag: 'market:x:treasury', observedAt: daysAgo(5), expiresAfterDays: 3 }
            ], 'delta');
            const doc = storedDoc(database, ADDRESS_A, 'market:x:treasury');
            expect(doc.active).toBe(true);
            expect(doc.sources[0].observedAt.getTime()).toBe(newer.getTime());
        });

        it('gives a withdrawn element coming back the date of the new evidence', async () => {
            await service.syncSource('rental-markets', [{ address: ADDRESS_A, tag: 'market:x:treasury', observedAt: daysAgo(1) }], 'delta');
            await service.syncSource('rental-markets', [], 'delta', [{ address: ADDRESS_A, tag: 'market:x:treasury' }]);
            const back = daysAgo(4);
            await service.syncSource('rental-markets', [{ address: ADDRESS_A, tag: 'market:x:treasury', observedAt: back }], 'delta');
            const doc = storedDoc(database, ADDRESS_A, 'market:x:treasury');
            expect(doc.active).toBe(true);
            expect(doc.sources[0].observedAt.getTime()).toBe(back.getTime());
        });

        it('rejects a date in the future and an invalid date', async () => {
            const result = await service.syncSource('rental-markets', [
                { address: ADDRESS_A, tag: 'market:x:treasury', observedAt: new Date(Date.now() + DAY_MS) },
                { address: ADDRESS_B, tag: 'market:x:treasury', observedAt: new Date('not a date') }
            ], 'delta');
            expect(result).toMatchObject({ added: 0, rejected: 2 });
        });
    });

    describe('expiresAfterDays', () => {
        it('stores the expiry with the element and clears it when an assertion leaves it out', async () => {
            await service.syncSource('rental-markets', [
                { address: ADDRESS_A, tag: 'market:x:treasury', observedAt: daysAgo(1), expiresAfterDays: 30 }
            ], 'delta');
            expect(storedDoc(database, ADDRESS_A, 'market:x:treasury').sources[0].expiresAfterDays).toBe(30);

            await service.syncSource('rental-markets', [{ address: ADDRESS_A, tag: 'market:x:treasury', observedAt: daysAgo(1) }], 'delta');
            expect(storedDoc(database, ADDRESS_A, 'market:x:treasury').sources[0].expiresAfterDays).toBeUndefined();
        });

        it('rejects an expiry that is not a whole number of days in range', async () => {
            const result = await service.syncSource('rental-markets', [
                { address: ADDRESS_A, tag: 'market:x:a', expiresAfterDays: 0 },
                { address: ADDRESS_A, tag: 'market:x:b', expiresAfterDays: 1.5 },
                { address: ADDRESS_A, tag: 'market:x:c', expiresAfterDays: 3651 }
            ], 'delta');
            expect(result).toMatchObject({ added: 0, rejected: 3 });
        });

        it('does not store a new pair whose evidence is already past its expiry', async () => {
            const result = await service.syncSource('rental-markets', [
                { address: ADDRESS_A, tag: 'market:x:treasury', observedAt: daysAgo(40), expiresAfterDays: 30 }
            ], 'delta');
            expect(result).toMatchObject({ added: 0, expired: 1, withdrawn: 0 });
            expect(storedDoc(database, ADDRESS_A, 'market:x:treasury')).toBeUndefined();
        });

        it('withdraws a live element when the newest evidence it can claim has expired', async () => {
            // Stored eleven days ago with a 30-day expiry, then reasserted with
            // a ten-day expiry: the stored date is the newest evidence, and it
            // is past the new limit, so the tag goes rather than staying live.
            await service.syncSource('rental-markets', [
                { address: ADDRESS_A, tag: 'market:x:treasury', observedAt: daysAgo(11), expiresAfterDays: 30 }
            ], 'delta');
            const result = await service.syncSource('rental-markets', [
                { address: ADDRESS_A, tag: 'market:x:treasury', observedAt: daysAgo(20), expiresAfterDays: 10 }
            ], 'delta');
            expect(result).toMatchObject({ expired: 1, withdrawn: 1 });
            expect(storedDoc(database, ADDRESS_A, 'market:x:treasury').active).toBe(false);
            expect(logger.info).toHaveBeenCalledWith(
                expect.objectContaining({ address: ADDRESS_A, tag: 'market:x:treasury', source: 'rental-markets', expiresAfterDays: 10 }),
                'Address tag expired'
            );
        });

        it('does not withdraw an expired pair a second time in snapshot mode', async () => {
            await service.syncSource('rental-markets', [
                { address: ADDRESS_A, tag: 'market:x:treasury', observedAt: daysAgo(11) },
                { address: ADDRESS_B, tag: 'market:x:treasury', observedAt: daysAgo(1) }
            ], 'snapshot');
            const result = await service.syncSource('rental-markets', [
                { address: ADDRESS_A, tag: 'market:x:treasury', observedAt: daysAgo(11), expiresAfterDays: 10 },
                { address: ADDRESS_B, tag: 'market:x:treasury', observedAt: daysAgo(1), expiresAfterDays: 10 }
            ], 'snapshot');
            expect(result).toMatchObject({ refreshed: 1, expired: 1, withdrawn: 1 });
        });
    });

    describe('expireSources', () => {
        it('withdraws elements past their expiry and leaves the rest', async () => {
            await service.syncSource('rental-markets', [
                { address: ADDRESS_A, tag: 'market:x:treasury', observedAt: daysAgo(9), expiresAfterDays: 10 },
                { address: ADDRESS_B, tag: 'market:x:treasury', observedAt: daysAgo(5), expiresAfterDays: 10 }
            ], 'delta');
            await service.syncSource('ofac-sdn', [{ address: ADDRESS_B, tag: 'ofac:sdn' }], 'delta');

            // Two days on, A is eleven days old and past its ten; B is seven.
            const expired = await service.expireSources(new Date(Date.now() + 2 * DAY_MS));

            expect(expired).toBe(1);
            expect(storedDoc(database, ADDRESS_A, 'market:x:treasury').active).toBe(false);
            expect(storedDoc(database, ADDRESS_A, 'market:x:treasury').sources[0].withdrawnAt).toBeInstanceOf(Date);
            expect(storedDoc(database, ADDRESS_B, 'market:x:treasury').active).toBe(true);
            expect(storedDoc(database, ADDRESS_B, 'ofac:sdn').active).toBe(true);
            expect(logger.info).toHaveBeenCalledWith(
                expect.objectContaining({ address: ADDRESS_A, tag: 'market:x:treasury', source: 'rental-markets' }),
                'Address tag expired'
            );
        });

        it('does not withdraw an element a sync refreshed after the sweep read it', async () => {
            // The sweep and a source's sync are separate scheduler jobs, so a
            // sync can refresh an element between the sweep's read and its
            // write. The sweep is handed the stale read to reproduce that.
            await service.syncSource('rental-markets', [
                { address: ADDRESS_A, tag: 'market:x:treasury', observedAt: daysAgo(4), expiresAfterDays: 5 }
            ], 'delta');
            const stale = database.getCollectionData(ADDRESS_TAGS_COLLECTION)
                .map((doc: any) => ({ ...doc, sources: doc.sources.map((element: any) => ({ ...element })) }));
            await service.syncSource('rental-markets', [
                { address: ADDRESS_A, tag: 'market:x:treasury', observedAt: daysAgo(1), expiresAfterDays: 5 }
            ], 'delta');
            const real = (database.getCollection as any).getMockImplementation();
            (database.getCollection as any).mockImplementation((name: string) => {
                const collection = real(name);
                return Object.assign(Object.create(collection), { find: () => ({ toArray: async () => stale }) });
            });

            expect(await service.expireSources(new Date(Date.now() + 2 * DAY_MS))).toBe(0);
            const doc = storedDoc(database, ADDRESS_A, 'market:x:treasury');
            expect(doc.active).toBe(true);
            expect(doc.sources[0].withdrawnAt).toBeUndefined();
        });

        it('never touches an element with no expiry, however old', async () => {
            await service.syncSource('rental-markets', [{ address: ADDRESS_A, tag: 'market:x:treasury', observedAt: daysAgo(400) }], 'delta');
            expect(await service.expireSources()).toBe(0);
            expect(storedDoc(database, ADDRESS_A, 'market:x:treasury').active).toBe(true);
        });

        it('keeps a tag live when a human also claims it', async () => {
            await service.syncSource('tagpacks', [{ address: ADDRESS_A, tag: 'exchange', observedAt: daysAgo(4), expiresAfterDays: 5 }], 'delta');
            await service.createTags([{ address: ADDRESS_A, tag: 'exchange' }]);
            expect(await service.expireSources(new Date(Date.now() + 2 * DAY_MS))).toBe(1);
            const doc = storedDoc(database, ADDRESS_A, 'exchange');
            expect(doc.active).toBe(true);
            expect(doc.sources[0].withdrawnAt).toBeInstanceOf(Date);
        });

        it('marks a document inactive when every source on it expires in one run', async () => {
            await service.syncSource('tagpacks', [{ address: ADDRESS_A, tag: 'exchange', observedAt: daysAgo(4), expiresAfterDays: 5 }], 'delta');
            await service.syncSource('por-registry', [{ address: ADDRESS_A, tag: 'exchange', observedAt: daysAgo(4), expiresAfterDays: 5 }], 'delta');
            expect(await service.expireSources(new Date(Date.now() + 2 * DAY_MS))).toBe(2);
            const doc = storedDoc(database, ADDRESS_A, 'exchange');
            expect(doc.active).toBe(false);
            expect(doc.sources.every((element: any) => element.withdrawnAt instanceof Date)).toBe(true);
        });
    });

    describe('hand-added tags', () => {
        const PAIR = { address: ADDRESS_A, tag: 'exchange' };

        it('never expires unless an expiry was set', async () => {
            await service.createTags([PAIR]);
            expect(await service.expireManualClaims(new Date(Date.now() + 4000 * DAY_MS))).toBe(0);
            const [tag] = await service.getTagsByAddresses([ADDRESS_A]);
            expect(tag.manualExpiry).toBeUndefined();
        });

        it('removes the tag once its expiry passes, and logs it like an expired machine tag', async () => {
            await service.createTags([{ ...PAIR, expiresAfterDays: 40, observedAt: daysAgo(10) }]);
            expect(await service.expireManualClaims(new Date(Date.now() + 29 * DAY_MS))).toBe(0);
            expect(await service.expireManualClaims(new Date(Date.now() + 31 * DAY_MS))).toBe(1);
            expect(storedDoc(database, ADDRESS_A, 'exchange')).toBeUndefined();
            expect(logger.info).toHaveBeenCalledWith(
                expect.objectContaining({ ...PAIR, source: 'manual', expiresAfterDays: 40 }),
                'Address tag expired'
            );
        });

        it('withdraws only the hand-added claim when a machine source also asserts the tag', async () => {
            await service.createTags([{ ...PAIR, expiresAfterDays: 5 }]);
            await service.syncSource('tagpacks', [PAIR], 'delta');
            expect(await service.expireManualClaims(new Date(Date.now() + 6 * DAY_MS))).toBe(1);
            const doc = storedDoc(database, ADDRESS_A, 'exchange');
            expect(doc).toMatchObject({ manual: false, active: true });
            expect(doc.manualExpiry).toBeUndefined();
        });

        it('leaves the expiry alone on a plain repeat, renews it, and lifts it with null', async () => {
            await service.createTags([{ ...PAIR, expiresAfterDays: 40, observedAt: daysAgo(10) }]);
            const [repeated] = await service.createTags([PAIR]);
            expect(repeated.manualExpiry?.expiresAfterDays).toBe(40);

            const seen = daysAgo(2);
            const [renewed] = await service.createTags([{ ...PAIR, expiresAfterDays: 20, observedAt: seen }]);
            expect(renewed.manualExpiry).toEqual({ observedAt: seen, expiresAfterDays: 20 });

            const [lifted] = await service.createTags([{ ...PAIR, expiresAfterDays: null }]);
            expect(lifted.manualExpiry).toBeUndefined();
        });

        it('never moves the evidence date backwards', async () => {
            const newer = daysAgo(1);
            await service.createTags([{ ...PAIR, expiresAfterDays: 40, observedAt: newer }]);
            const [tag] = await service.createTags([{ ...PAIR, expiresAfterDays: 40, observedAt: daysAgo(9) }]);
            expect(tag.manualExpiry?.observedAt.getTime()).toBe(newer.getTime());
        });

        it('keeps newer evidence another request stored after this one read the pair', async () => {
            const newer = daysAgo(1);
            await service.createTags([{ ...PAIR, expiresAfterDays: 40, observedAt: newer }]);
            const real = (database.getCollection as any).getMockImplementation();
            // The first read in createTags sees no document, as it would had
            // the other request written just after it.
            let reads = 0;
            (database.getCollection as any).mockImplementation((name: string) => {
                const collection = real(name);
                return Object.assign(Object.create(collection), {
                    find: (filter: unknown) => {
                        reads += 1;
                        return reads === 1 ? { sort: () => ({ toArray: async () => [] }) } : collection.find(filter);
                    }
                });
            });

            const [tag] = await service.createTags([{ ...PAIR, expiresAfterDays: 20, observedAt: daysAgo(9) }]);
            expect(tag.manualExpiry).toEqual({ observedAt: newer, expiresAfterDays: 40 });
        });

        it('keeps the expiry through a rename, including one that moves the claim off a machine tag', async () => {
            await service.createTags([{ ...PAIR, expiresAfterDays: 40 }]);
            const [renamed] = await service.updateTags([{ address: ADDRESS_A, oldTag: 'exchange', newTag: 'custodian' }]);
            expect(renamed.manualExpiry?.expiresAfterDays).toBe(40);

            await service.syncSource('tagpacks', [{ address: ADDRESS_A, tag: 'custodian' }], 'delta');
            const [moved] = await service.updateTags([{ address: ADDRESS_A, oldTag: 'custodian', newTag: 'broker' }]);
            expect(moved.manualExpiry?.expiresAfterDays).toBe(40);
            expect(storedDoc(database, ADDRESS_A, 'custodian').manualExpiry).toBeUndefined();
        });

        it('refuses a bad or already passed expiry before writing any of the batch', async () => {
            const good = { address: ADDRESS_B, tag: 'exchange' };
            await expect(service.createTags([good, { ...PAIR, expiresAfterDays: 0 }])).rejects.toThrow(/^Invalid expiresAfterDays/);
            await expect(service.createTags([good, { ...PAIR, observedAt: daysAgo(1) }])).rejects.toThrow(/^Invalid observedAt/);
            await expect(service.createTags([good, { ...PAIR, expiresAfterDays: 5, observedAt: daysAgo(6) }])).rejects.toThrow(/^Invalid expiry/);
            expect(database.getCollectionData(ADDRESS_TAGS_COLLECTION)).toHaveLength(0);
        });

        it('leaves alone a claim renewed after the sweep read it', async () => {
            await service.createTags([{ ...PAIR, expiresAfterDays: 5, observedAt: daysAgo(4) }]);
            const stale = [structuredClone(storedDoc(database, ADDRESS_A, 'exchange'))];
            await service.createTags([{ ...PAIR, expiresAfterDays: 5 }]);
            const real = (database.getCollection as any).getMockImplementation();
            (database.getCollection as any).mockImplementation((name: string) => {
                const collection = real(name);
                return Object.assign(Object.create(collection), { find: () => ({ toArray: async () => stale }) });
            });

            expect(await service.expireManualClaims(new Date(Date.now() + 2 * DAY_MS))).toBe(0);
            expect(storedDoc(database, ADDRESS_A, 'exchange')).toMatchObject({ manual: true, active: true });
        });

        it('keeps a renewal when the sweep runs in the middle of it', async () => {
            // Restoring the claim before replacing its passed expiry would let
            // the sweep delete the tag, and the renewal would then report
            // success with nothing stored.
            await service.createTags([{ ...PAIR, expiresAfterDays: 5, observedAt: daysAgo(4) }]);
            const real = (database.getCollection as any).getMockImplementation();
            let writes = 0;
            (database.getCollection as any).mockImplementation((name: string) => {
                const collection = real(name);
                return Object.assign(Object.create(collection), {
                    findOneAndUpdate: async (filter: unknown, update: unknown, options?: unknown) => {
                        writes += 1;
                        const first = writes === 1;
                        const result = await collection.findOneAndUpdate(filter, update, options);
                        if (first) {
                            await service.expireManualClaims(new Date(Date.now() + 2 * DAY_MS));
                        }
                        return result;
                    }
                });
            });

            const seen = daysAgo(1);
            const [renewed] = await service.createTags([{ ...PAIR, expiresAfterDays: 30, observedAt: seen }]);
            expect(renewed?.manualExpiry).toEqual({ observedAt: seen, expiresAfterDays: 30 });
            // Proves the sweep really ran between the write and the read back.
            expect(writes).toBeGreaterThan(0);
        });
    });
});
