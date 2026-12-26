/**
 * @fileoverview Unit tests for the Stablecoin Scanner source: which entities
 * become tags, what each tag cites, and how a failed or busy API is handled.
 * Every response is a fixture, so the suite never calls the real API.
 */

import { describe, it, expect, vi } from 'vitest';
import { createMockDatabaseService } from '../../../tests/vitest/mocks/database-service.js';
import { AddressTagService, ADDRESS_TAGS_COLLECTION } from '../services/address-tag.service.js';
import { LABEL_TAG_PREFIXES } from '../services/requireTagText.js';
import { TagIngestionService } from '../services/tag-ingestion.service.js';
import { ENTITY_KIND_PREFIXES, MAX_ENTITY_ADDRESSES, STABLECOIN_SCANNER_SOURCE_ID, StablecoinScannerSource } from '../sources/StablecoinScannerSource.js';

const ADDRESS_A = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const ADDRESS_B = 'TEkxiTehnzSmSe2XqrBj4w32RUN966rdz8';

/** One canned answer: a status, a body, and an optional Retry-After value. */
interface IReply {
    status?: number;
    body?: unknown;
    retryAfter?: string;
}

/**
 * Build a fetch stand-in that answers from a function of the requested URL.
 *
 * @param reply - Chooses the answer for each URL.
 * @returns The stand-in, as a spy so tests can count calls.
 */
function fakeFetch(reply: (url: URL) => IReply) {
    return vi.fn(async (input: string) => {
        const { status = 200, body = {}, retryAfter } = reply(new URL(input));
        return {
            status,
            headers: new Headers(retryAfter ? { 'Retry-After': retryAfter } : {}),
            json: async () => body
        };
    }) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
}

/**
 * Answer for a set of entities, each with one page of addresses.
 *
 * @param entities - Slug, kind, and address rows of each entity.
 * @returns A reply function for {@link fakeFetch}.
 */
function catalog(entities: Array<{ slug: string; kind: string; rows?: unknown[]; total?: number }>) {
    return (url: URL): IReply => {
        const slug = url.pathname.split('/')[3];
        const entity = entities.find((item) => item.slug === slug);
        const rows = entity?.rows ?? [];
        return entity
            ? { body: { total: entity.total ?? rows.length, pages: rows.length > 0 ? 1 : 0, items: rows } }
            : { body: { items: entities.map((item) => ({ slug: item.slug, name: item.slug.toUpperCase(), kind: item.kind })) } };
    };
}

describe('StablecoinScannerSource', () => {
    it('tags exchanges, bridges, and DEXes by kind and name, and skips other kinds', async () => {
        const fetchImpl = fakeFetch(catalog([
            { slug: 'binance', kind: 'exchange', rows: [{ address: ADDRESS_A, role: 'listed', derived: false }] },
            { slug: 'debridge', kind: 'bridge', rows: [{ address: ADDRESS_B, role: 'dln_source', derived: false }] },
            { slug: 'sunswap-v2', kind: 'dex', rows: [{ address: ADDRESS_B, role: 'dex_pool', derived: false }] },
            { slug: 'gmx-v2', kind: 'derivatives', rows: [{ address: ADDRESS_A }] }
        ]));
        const { assertions, withdrawn } = await new StablecoinScannerSource(fetchImpl).fetch();
        expect(assertions.map((item) => item.tag)).toEqual(['exchange:binance', 'bridge:debridge', 'dex:sunswap-v2']);
        expect(assertions[0]).toEqual({
            address: ADDRESS_A,
            tag: 'exchange:binance',
            ref: 'ACHIVX Stablecoin Scanner: BINANCE (listed)',
            url: `https://stablescan.achivx.com/address/${ADDRESS_A}`
        });
        expect(withdrawn).toBeUndefined();
    });

    it('says in the citation when an address was inferred rather than listed', async () => {
        const fetchImpl = fakeFetch(catalog([
            { slug: 'gate', kind: 'exchange', rows: [{ address: ADDRESS_A, role: 'collector', derived: true }] }
        ]));
        const { assertions } = await new StablecoinScannerSource(fetchImpl).fetch();
        expect(assertions[0].tag).toBe('exchange:gate');
        expect(assertions[0].ref).toContain('GATE (collector, inferred from on-chain activity)');
    });

    it('skips an entity whose list is long enough to hold customer deposit addresses', async () => {
        const fetchImpl = fakeFetch(catalog([
            { slug: 'okx', kind: 'exchange', rows: [{ address: ADDRESS_A }], total: MAX_ENTITY_ADDRESSES + 1 },
            { slug: 'binance', kind: 'exchange', rows: [{ address: ADDRESS_B }], total: 1 }
        ]));
        const { assertions } = await new StablecoinScannerSource(fetchImpl).fetch();
        expect(assertions.map((item) => item.tag)).toEqual(['exchange:binance']);
    });

    it('reads every page of an entity', async () => {
        const fetchImpl = fakeFetch((url) => {
            const page = url.searchParams.get('page');
            return page
                ? { body: { total: 101, pages: 2, items: [{ address: page === '1' ? ADDRESS_A : ADDRESS_B }] } }
                : { body: { items: [{ slug: 'bybit', name: 'Bybit', kind: 'exchange' }] } };
        });
        const { assertions } = await new StablecoinScannerSource(fetchImpl).fetch();
        expect(assertions.map((item) => item.address)).toEqual([ADDRESS_A, ADDRESS_B]);
    });

    it('waits as long as a busy API asks, then repeats the request', async () => {
        const answer = catalog([{ slug: 'binance', kind: 'exchange', rows: [{ address: ADDRESS_A }] }]);
        let calls = 0;
        const fetchImpl = fakeFetch((url) => {
            calls += 1;
            return calls === 1 ? { status: 429, retryAfter: '7' } : answer(url);
        });
        const sleep = vi.fn(async () => undefined);
        const { assertions } = await new StablecoinScannerSource(fetchImpl, sleep).fetch();
        expect(sleep).toHaveBeenCalledExactlyOnceWith(7000);
        expect(assertions).toHaveLength(1);
    });

    it('gives up on an API that stays busy', async () => {
        const fetchImpl = fakeFetch(() => ({ status: 503 }));
        const sleep = vi.fn(async () => undefined);
        await expect(new StablecoinScannerSource(fetchImpl, sleep).fetch()).rejects.toThrow(/HTTP 503/);
        expect(fetchImpl).toHaveBeenCalledTimes(4);
    });

    it('fails the run when one entity fails, so a missing exchange is not reported as success', async () => {
        const answer = catalog([
            { slug: 'binance', kind: 'exchange', rows: [{ address: ADDRESS_A }] },
            { slug: 'bybit', kind: 'exchange' }
        ]);
        const fetchImpl = fakeFetch((url) => (url.pathname.includes('bybit') ? { status: 500 } : answer(url)));
        await expect(new StablecoinScannerSource(fetchImpl).fetch()).rejects.toThrow(/HTTP 500.*bybit/);
    });

    it('refuses a changed response format', async () => {
        await expect(new StablecoinScannerSource(fakeFetch(() => ({ body: { rows: [] } }))).fetch())
            .rejects.toThrow(/unexpected response/);
        await expect(new StablecoinScannerSource(fakeFetch(() => ({ body: { items: [] } }))).fetch())
            .rejects.toThrow(/no TRON addresses/);
        const noCount = fakeFetch((url) => (url.pathname.endsWith('/addresses')
            ? { body: { items: [{ address: ADDRESS_A }] } }
            : { body: { items: [{ slug: 'okx', name: 'OKX', kind: 'exchange' }] } }));
        await expect(new StablecoinScannerSource(noCount).fetch()).rejects.toThrow(/no address count/);
    });

    it('uses exactly the reserved label prefixes, so a person cannot add one of these tags', () => {
        expect(Object.values(ENTITY_KIND_PREFIXES).sort()).toEqual([...LABEL_TAG_PREFIXES].sort());
    });

    it('keeps a tag whose address has left the published list', async () => {
        const database = createMockDatabaseService();
        const logger = { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn(), child: vi.fn() } as any;
        AddressTagService.resetForTests();
        AddressTagService.setDependencies({ database, logger, changeRecorder: { recordChange: vi.fn(async () => undefined) } });
        const ingestion = new TagIngestionService({ tags: AddressTagService.getInstance(), database, logger });
        let rows = [{ address: ADDRESS_A }, { address: ADDRESS_B }];
        ingestion.registerSource(new StablecoinScannerSource(
            fakeFetch((url) => catalog([{ slug: 'binance', kind: 'exchange', rows }])(url))
        ));

        expect(await ingestion.runSource(STABLECOIN_SCANNER_SOURCE_ID)).toMatchObject({ added: 2, withdrawn: 0 });
        rows = [{ address: ADDRESS_A }];
        expect(await ingestion.runSource(STABLECOIN_SCANNER_SOURCE_ID)).toMatchObject({ added: 0, refreshed: 1, withdrawn: 0 });
        const docs = database.getCollectionData(ADDRESS_TAGS_COLLECTION);
        expect(docs.find((doc: any) => doc.address === ADDRESS_B)).toMatchObject({ tag: 'exchange:binance', active: true });
    });
});
