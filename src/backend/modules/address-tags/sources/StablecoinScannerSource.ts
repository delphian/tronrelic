/**
 * @fileoverview Names the TRON wallets and contracts of exchanges, bridges,
 * and decentralized exchanges (DEXes), from the public API of ACHIVX's
 * Stablecoin Scanner.
 *
 * These tags are labels, not risk warnings. Tags are only ever added: the
 * source reports as a delta and never sends a withdrawal, so an address that
 * leaves the published lists keeps its tag until an admin removes the record.
 *
 * Facts about the API (https://stablescan.achivx.com/agents.md):
 * - No key is needed. The limit is 1,200 requests a minute.
 * - A busy server answers 202, 429, or 503 and says when to ask again.
 * - `group=own` holds an entity's main addresses, 100 to a page. An entity
 *   with nothing on TRON answers 200 with a total of 0.
 * - Some exchanges' own lists mix in customer deposit addresses, which is why
 *   an entity with a very long list is skipped.
 * - The lists are rebuilt once a day, by about 12:30 UTC.
 * - The API terms allow storing and publishing the results. They ask for
 *   credit, which each tag's `ref` and `url` give.
 */

import type { IAddressTagAssertion } from '@/types';
import type { ITagSource, ITagSourceResult } from './ITagSource.js';

/** The source id written into `sources[].id` on tagged documents. */
export const STABLECOIN_SCANNER_SOURCE_ID = 'stablecoin-scanner';

/**
 * The tag prefix for each kind of entity this source imports. A kind missing
 * here, such as the scanner's `derivatives`, is not imported. Every prefix
 * must also be in `LABEL_TAG_PREFIXES`, which stops a person adding one by hand.
 */
export const ENTITY_KIND_PREFIXES: Readonly<Record<string, string>> = {
    exchange: 'exchange:',
    bridge: 'bridge:',
    dex: 'dex:'
};

/**
 * The most main addresses an entity may list on TRON and still be imported.
 * The largest real set seen is under 50, while the lists that mix in customer
 * deposit addresses start near 1,000, so 500 separates the two.
 */
export const MAX_ENTITY_ADDRESSES = 500;

/** Site root, used for both the API and the page each tag cites. */
const SCANNER_URL = 'https://stablescan.achivx.com';

/** Addresses asked for in one request, the most the API allows. */
const PAGE_SIZE = 100;

/** Attempts at one request before the run fails. */
const MAX_ATTEMPTS = 4;

/** Wait between attempts when the API does not say how long, and the longest wait accepted. */
const DEFAULT_RETRY_SECONDS = 5;
const MAX_RETRY_SECONDS = 60;

/** Time allowed for one request, so a stalled connection cannot hold the run open. */
const REQUEST_TIMEOUT_MS = 30_000;

/** Statuses the API uses to say "ask again shortly". */
const RETRY_STATUSES: readonly number[] = [202, 429, 503];

/** The fields read from one entry of the entity list. */
interface IScannerEntity {
    slug: string;
    name: string;
    kind: string;
}

/** The fields read from one address row. */
interface IScannerAddress {
    address: string;
    role?: string;
    /** True when the scanner inferred the address from on-chain activity. */
    derived?: boolean;
}

/** The fields read from one page of an entity's addresses. */
interface IScannerAddressPage {
    total: number;
    pages: number;
    items: IScannerAddress[];
}

/**
 * Wait before repeating a request the API asked us to repeat.
 *
 * @param ms - Milliseconds to wait.
 * @returns A promise that resolves once the time has passed.
 */
function wait(ms: number): Promise<void> {
    return new Promise((resolve) => { setTimeout(resolve, ms); });
}

/**
 * The Stablecoin Scanner source. Any request that still fails after its
 * retries fails the whole run, so the Sources tab shows the problem instead of
 * a success that quietly missed an exchange.
 */
export class StablecoinScannerSource implements ITagSource {
    public readonly id = STABLECOIN_SCANNER_SOURCE_ID;
    /** Delta rather than snapshot, because a snapshot withdraws whatever is missing from it. */
    public readonly mode = 'delta' as const;
    public readonly publish = 'direct' as const;
    /** Daily at 15:00 UTC, after the scanner has finished rebuilding its lists. */
    public readonly cron = '0 0 15 * * *';

    /**
     * @param fetchImpl - HTTP implementation, injectable so tests never reach the network.
     * @param sleep - Waits between attempts, injectable so tests do not really wait.
     */
    constructor(
        private readonly fetchImpl: typeof fetch = fetch,
        private readonly sleep: (ms: number) => Promise<void> = wait
    ) {}

    /** @inheritdoc */
    public async fetch(): Promise<ITagSourceResult> {
        const entities = await this.fetchEntities();
        const assertions: IAddressTagAssertion[] = [];
        // One request at a time, which keeps the run far below the API's limit.
        for (const entity of entities) {
            for (const row of await this.fetchAddresses(entity.slug)) {
                assertions.push(this.toAssertion(entity, row));
            }
        }
        // The scanner has listed TRON wallets for dozens of entities, so none
        // at all means the response format changed.
        if (assertions.length === 0) {
            throw new Error('Stablecoin Scanner listed no TRON addresses; check whether its API format has changed');
        }
        return { assertions };
    }

    /**
     * Read the entity list and keep the kinds that have a tag prefix.
     *
     * @returns The entities whose addresses should be imported.
     */
    private async fetchEntities(): Promise<IScannerEntity[]> {
        const body = await this.request<{ items: IScannerEntity[] }>('/v1/entities');
        return body.items.filter((entity) => Object.hasOwn(ENTITY_KIND_PREFIXES, entity.kind));
    }

    /**
     * Read every main TRON address of one entity.
     *
     * @param slug - The scanner's id for the entity.
     * @returns The addresses, or none when the entity has nothing on TRON or
     *          its list is too long to be only its own wallets.
     */
    private async fetchAddresses(slug: string): Promise<IScannerAddress[]> {
        const rows: IScannerAddress[] = [];
        let page = 1;
        let pages = 1;
        do {
            const body = await this.request<IScannerAddressPage>(
                `/v1/entities/${encodeURIComponent(slug)}/addresses?chain=tron&group=own&limit=${PAGE_SIZE}&page=${page}`
            );
            // Without a numeric total and page count the size check below
            // would pass silently, so a changed format has to fail here.
            if (!Number.isInteger(body.total) || !Number.isInteger(body.pages)) {
                throw new Error(`Stablecoin Scanner sent no address count for '${slug}'`);
            }
            if (body.total > MAX_ENTITY_ADDRESSES) {
                return [];
            }
            rows.push(...body.items);
            pages = Math.min(body.pages, Math.ceil(MAX_ENTITY_ADDRESSES / PAGE_SIZE));
            page += 1;
        } while (page <= pages);
        return rows;
    }

    /**
     * Build the tag for one address. The citation carries the role and says
     * when the scanner inferred the address, because the tag text shows neither.
     *
     * @param entity - The entity the address belongs to.
     * @param row - The address as the scanner lists it.
     * @returns The assertion for `syncSource`.
     */
    private toAssertion(entity: IScannerEntity, row: IScannerAddress): IAddressTagAssertion {
        const role = row.role ?? 'role not given';
        const basis = row.derived ? `${role}, inferred from on-chain activity` : role;
        return {
            address: row.address,
            tag: `${ENTITY_KIND_PREFIXES[entity.kind]}${entity.slug}`,
            ref: `ACHIVX Stablecoin Scanner: ${entity.name} (${basis})`,
            url: `${SCANNER_URL}/address/${encodeURIComponent(row.address)}`
        };
    }

    /**
     * Request one API path, repeating it when the API says it is busy.
     *
     * @param path - Path and query below the site root.
     * @returns The parsed body, checked to hold an `items` array.
     */
    private async request<T extends { items: unknown[] }>(path: string): Promise<T> {
        for (let attempt = 1; ; attempt += 1) {
            const response = await this.fetchImpl(`${SCANNER_URL}${path}`, {
                headers: { Accept: 'application/json' },
                signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
            });
            if (response.status === 200) {
                const body = await response.json() as T | null;
                if (!body || !Array.isArray(body.items)) {
                    throw new Error(`Stablecoin Scanner sent an unexpected response for ${path}`);
                }
                return body;
            }
            if (!RETRY_STATUSES.includes(response.status) || attempt === MAX_ATTEMPTS) {
                throw new Error(`Stablecoin Scanner request failed: HTTP ${response.status} for ${path}`);
            }
            const asked = Number(response.headers.get('Retry-After'));
            const seconds = asked > 0 ? Math.min(asked, MAX_RETRY_SECONDS) : DEFAULT_RETRY_SECONDS;
            await this.sleep(seconds * 1000);
        }
    }
}
