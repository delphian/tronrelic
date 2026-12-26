/**
 * @fileoverview API client for the address-tags module.
 *
 * Thin fetch wrappers over the module's two HTTP surfaces: the public read
 * routes (`/api/address-tags/*`) and the mutation routes
 * (`/api/admin/system/address-tags/*`, `requireAdmin`). Same-origin calls carry
 * the Better Auth session cookie automatically, which the admin gate consults —
 * no token plumbing here. Every function throws on a non-2xx response so callers
 * surface the failure in the UI.
 *
 * The split matters to callers: any visitor, signed in or not, may *read* an
 * address's tags, but only an admin may change them, so a UI offering an edit
 * affordance gates it on admin group membership.
 */

import type {
    IAddressTagCreateInput,
    IAddressTagDeleteByTagResult,
    IAddressTagJudgement,
    IAddressTagJudgementInput,
    IAddressTagPair,
    IAddressTagRecordedChange,
    IAddressTagRename,
    IAddressTagSummary
} from '@/types';

const BASE = '/api/admin/system/address-tags';
const USER_BASE = '/api/address-tags';

export type { IAddressTagCreateInput, IAddressTagPair, IAddressTagRename } from '@/types';

/**
 * The vocabulary summary as it arrives over the wire. Re-exported from the
 * types package unchanged rather than restated with string dates like the
 * views below, because the summary carries counts only — there is no timestamp
 * in it for JSON to turn into a string.
 */
export type { IAddressTagCount, IAddressTagDeleteByTagResult, IAddressTagSummary } from '@/types';

/**
 * Wire shape of one stored assignment — `IAddressTag` with its dates as the
 * ISO strings JSON delivers them in.
 */
export interface IAddressTagView extends IAddressTagPair {
    /** ISO timestamp of first creation. */
    createdAt: string;
    /** ISO timestamp of the last rename or expiry change. */
    updatedAt: string;
    /** True when a person added the tag, false when only a machine source asserts it. */
    manual: boolean;
    /** When the hand-added claim expires; absent when it never does. */
    manualExpiry?: {
        /** ISO timestamp the lifetime is counted from. */
        observedAt: string;
        /** The lifetime in days. */
        expiresAfterDays: number;
    };
}

/**
 * Wire shape of one address and every tag on it — `IAddressTagGroup` with its
 * dates as the ISO strings JSON delivers them in.
 */
export interface IAddressTagGroupView {
    /** The tagged TRON address. */
    address: string;
    /** Every assignment on this address, ordered by tag. */
    tags: IAddressTagView[];
    /** ISO timestamp of the most recently changed tag on this address. */
    updatedAt: string;
}

/**
 * Unwrap a response or raise its error message so the UI can toast it.
 *
 * @param response - The fetch response to check.
 * @param what - Verb phrase naming the failed action for the error message.
 * @returns The parsed JSON body.
 */
async function parse<T>(response: Response, what: string): Promise<T> {
    if (!response.ok) {
        const body = await response.json().catch(() => ({ error: `HTTP ${response.status}` }));
        throw new Error(body.error || `Failed to ${what} (HTTP ${response.status})`);
    }
    return response.json() as Promise<T>;
}

/**
 * Read every tag assigned to the given addresses.
 *
 * Batched by design: the caller passes as many addresses as it needs rendered,
 * so a table of a hundred chips costs one request instead of a hundred. The
 * read is public, so it works for anonymous visitors too.
 *
 * @param addresses - Base58 addresses to look up; a single address is a
 *        one-element array.
 * @returns Every stored `(address, tag)` assignment across those addresses.
 */
export async function getTagsByAddresses(addresses: string[]): Promise<IAddressTagView[]> {
    const query = new URLSearchParams({ addresses: addresses.join(',') });
    const data = await parse<{ tags: IAddressTagView[] }>(
        await fetch(`${USER_BASE}/by-address?${query.toString()}`),
        'load address tags'
    );
    return data.tags;
}

/**
 * Paged search over all assignments for the management table.
 *
 * @param query - Optional substring filter and pagination window.
 * @returns Matching assignments ordered by address then tag.
 */
export async function searchTags(query?: { search?: string; limit?: number; skip?: number }): Promise<IAddressTagView[]> {
    const params = new URLSearchParams();
    if (query?.search) params.set('search', query.search);
    if (query?.limit !== undefined) params.set('limit', String(query.limit));
    if (query?.skip !== undefined) params.set('skip', String(query.skip));
    const suffix = params.size > 0 ? `?${params.toString()}` : '';
    const data = await parse<{ tags: IAddressTagView[] }>(await fetch(`${BASE}/tags${suffix}`), 'search address tags');
    return data.tags;
}

/**
 * Typeahead lookup backing the shared `AddressSelector` control.
 *
 * Matches the term against both address text and tag text and returns whole
 * addresses with their full tag lists, so the dropdown can show an address
 * alongside the tags that explain why it surfaced. The read is public, so
 * anonymous visitors get suggestions too. Callers should still treat a failed
 * lookup as an absent enhancement, never as an error to surface.
 *
 * @param search - The partial address or tag text the user has typed.
 * @param limit - Maximum number of addresses to offer.
 * @returns Matching addresses, each with every tag attached to it.
 */
export async function suggestAddresses(search: string, limit?: number): Promise<IAddressTagGroupView[]> {
    const params = new URLSearchParams({ search });
    if (limit !== undefined) params.set('limit', String(limit));
    const data = await parse<{ addresses: IAddressTagGroupView[] }>(
        await fetch(`${USER_BASE}/suggest?${params.toString()}`),
        'suggest addresses'
    );
    return data.addresses;
}

/**
 * Paged, address-oriented search for the management table.
 *
 * Prefer this over `searchTags` wherever a row represents an address: the
 * server pages by address and returns each address's complete tag list, so a
 * grouped table cannot show the same address twice with a split list — which
 * is exactly what grouping a page of flat assignments client-side would do.
 *
 * @param query - Optional substring filter and address-wise pagination window.
 * @returns Matching addresses ordered ascending, each with all of its tags.
 */
export async function searchAddresses(query?: { search?: string; limit?: number; skip?: number }): Promise<IAddressTagGroupView[]> {
    const params = new URLSearchParams();
    if (query?.search) params.set('search', query.search);
    if (query?.limit !== undefined) params.set('limit', String(query.limit));
    if (query?.skip !== undefined) params.set('skip', String(query.skip));
    const suffix = params.size > 0 ? `?${params.toString()}` : '';
    const data = await parse<{ addresses: IAddressTagGroupView[] }>(
        await fetch(`${BASE}/addresses${suffix}`),
        'search tagged addresses'
    );
    return data.addresses;
}

/**
 * Load the tag vocabulary with its usage counts and the collection-wide
 * totals, for the summary panel above the management table.
 *
 * Ask for more tags than you intend to show at once. The response reports
 * `totalTags` for the whole vocabulary, so a caller holding the full list can
 * expand from "top ten" to "all of them" without a second request, and can say
 * honestly how many rows the server itself withheld when the limit does bite.
 *
 * @param limit - Maximum tag rows to return, taken from the most-used end.
 * @returns The counted vocabulary and the collection-wide totals.
 */
export async function getTagSummary(limit?: number): Promise<IAddressTagSummary> {
    const params = new URLSearchParams();
    if (limit !== undefined) params.set('limit', String(limit));
    const suffix = params.size > 0 ? `?${params.toString()}` : '';
    const data = await parse<{ summary: IAddressTagSummary }>(
        await fetch(`${BASE}/summary${suffix}`),
        'load address tag summary'
    );
    return data.summary;
}

/**
 * Create tag assignments (idempotent batch), or change the expiry of ones
 * already added by hand. Leaving `expiresAfterDays` out keeps whatever expiry
 * an existing tag has; null makes it permanent.
 *
 * @param tags - The `(address, tag)` pairs to create, each with an optional expiry.
 * @returns The stored records now present for the pairs.
 */
export async function createTags(tags: IAddressTagCreateInput[]): Promise<IAddressTagView[]> {
    const data = await parse<{ tags: IAddressTagView[] }>(await fetch(`${BASE}/tags`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tags })
    }), 'create address tags');
    return data.tags;
}

/**
 * Rename tags in place (old → new per address).
 *
 * @param renames - The rename instructions to apply.
 * @returns The stored records now present under the new tags.
 */
export async function updateTags(renames: IAddressTagRename[]): Promise<IAddressTagView[]> {
    const data = await parse<{ tags: IAddressTagView[] }>(await fetch(`${BASE}/tags`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ renames })
    }), 'rename address tags');
    return data.tags;
}

/**
 * Delete exact assignments.
 *
 * @param tags - The `(address, tag)` pairs to remove.
 * @returns The number of assignments removed.
 */
export async function deleteTags(tags: IAddressTagPair[]): Promise<number> {
    const data = await parse<{ deleted: number }>(await fetch(`${BASE}/tags/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tags })
    }), 'delete address tags');
    return data.deleted;
}

/**
 * Remove tags from every address that carries them, in one audited call.
 *
 * The server resolves the pairs itself, so the caller never has to page the
 * addresses and send them in batches of a thousand. A pair a machine source
 * also asserts keeps the source's claim, which is why the result reports
 * `matched`, `deleted`, and `retained` separately.
 *
 * @param tags - The exact tag values to remove everywhere.
 * @returns How many assignments carried the tags, how many were removed or
 *          had their human claim cleared, how many kept the tag through a
 *          machine source, and every address touched, so the caller can
 *          refresh each one's chips.
 */
export async function deleteTagsByTag(tags: string[]): Promise<IAddressTagDeleteByTagResult> {
    return parse<IAddressTagDeleteByTagResult>(await fetch(`${BASE}/tags/delete-by-tag`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tags })
    }), 'delete address tags everywhere');
}

/**
 * Counts one ingestion reconcile reported: what a source run, screen, or
 * verify pass actually changed.
 */
export interface ITagSyncResultView {
    /** The source id the pass ran for. */
    source: string;
    /** Assertions that created a document or joined an existing one. */
    added: number;
    /** Assertions already present whose element was re-confirmed. */
    refreshed: number;
    /** Stored assertions the pass stamped as withdrawn. */
    withdrawn: number;
    /** Assertions that failed validation and were skipped. */
    rejected: number;
}

/** One source's persisted run record, as the status endpoint reports it. */
export interface ITagSourceRunStateView {
    /** ISO timestamp of the last run attempt, successful or not. */
    lastAttemptAt?: string;
    /** ISO timestamp of the last successful reconcile. */
    lastSuccessAt?: string;
    /** Message from the most recent failure, or null after a clean run. */
    lastError?: string | null;
    /** Counts from the most recent successful reconcile. */
    lastResult?: ITagSyncResultView | null;
}

/** One row of the Sources status panel. */
export interface ITagSourceStatusView {
    /** Source id (`ofac-sdn`, `usdt-blacklist`, `stablecoin-scanner`, `chainalysis`). */
    id: string;
    /** How the source reports: complete state, changes only, or per-address. */
    mode: 'snapshot' | 'delta' | 'lookup';
    /** Direct publication or curation-quarantined (future). */
    publish: 'direct' | 'quarantined';
    /** Default cron for scheduled sources. */
    cron?: string;
    /** Whether scheduled runs are switched on. */
    enabled: boolean;
    /** Whether the source has what it needs to run (a key, for Chainalysis). */
    configured: boolean;
    /** True while a run is in flight. */
    running: boolean;
    /** Stored resume position, for delta sources. */
    cursor: string | null;
    /** The persisted run record. */
    state: ITagSourceRunStateView;
    /** The persisted verify-pass record, where the source supports one. */
    verifyState?: ITagSourceRunStateView;
}

/** The settings surface's read shape — the key itself is never returned. */
export interface IAddressTagsSettingsView {
    chainalysis: {
        /** Whether an API key is stored. */
        configured: boolean;
        /** Last four characters of the stored key, for recognition only. */
        keySuffix: string | null;
        /** The operator switch, independent of key presence. */
        enabled: boolean;
    };
    /** Scheduled sources' enable switches, keyed by source id. */
    sources: Record<string, { enabled: boolean }>;
}

/** Partial settings update the PUT surface accepts. */
export interface IAddressTagsSettingsUpdateView {
    chainalysis?: {
        /** A new key to store; null clears it; absence leaves it untouched. */
        apiKey?: string | null;
        /** New operator-switch value. */
        enabled?: boolean;
    };
    /** Per-source switch updates, keyed by source id. */
    sources?: Record<string, { enabled?: boolean }>;
}

/**
 * Load the per-source ingestion status for the Sources panel: last run, last
 * error, cursor, and the counts from the most recent reconcile. This is what
 * keeps a silently failing feed from looking identical to a clean one.
 *
 * @returns One status row per registered source.
 */
export async function getTagSources(): Promise<ITagSourceStatusView[]> {
    const data = await parse<{ sources: ITagSourceStatusView[] }>(
        await fetch(`${BASE}/sources`),
        'load tag source statuses'
    );
    return data.sources;
}

/**
 * Run one source now, for testing and recovery. The request awaits the whole
 * run — the OFAC download can take a minute — so the caller should show a
 * busy state rather than expecting an instant reply.
 *
 * @param id - The source to run (`ofac-sdn`, `usdt-blacklist`, or `stablecoin-scanner`).
 * @returns The reconcile counts the run produced.
 */
export async function runTagSource(id: string): Promise<ITagSyncResultView> {
    const data = await parse<{ result: ITagSyncResultView }>(
        await fetch(`${BASE}/sources/${encodeURIComponent(id)}/run`, { method: 'POST' }),
        'run tag source'
    );
    return data.result;
}

/**
 * Screen one address through Chainalysis on demand. A hit tags the address
 * `chainalysis:sanctioned`; a clean answer withdraws any prior flag.
 *
 * @param address - Base58 TRON address to screen.
 * @returns The reconcile counts for this one address.
 */
export async function screenAddress(address: string): Promise<ITagSyncResultView> {
    const data = await parse<{ result: ITagSyncResultView }>(
        await fetch(`${BASE}/screen`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ address })
        }),
        'screen address'
    );
    return data.result;
}

/**
 * Load the ingestion settings. The Chainalysis key is reported only as
 * configured/last-four — the form shows recognition state, never the value.
 *
 * @returns The current settings, key redacted.
 */
export async function getAddressTagsSettings(): Promise<IAddressTagsSettingsView> {
    const data = await parse<{ settings: IAddressTagsSettingsView }>(
        await fetch(`${BASE}/settings`),
        'load address-tags settings'
    );
    return data.settings;
}

export type { IAddressTagJudgementInput, IAddressTagJudgementEvidence } from '@/types';

/**
 * Wire shape of one ledger entry — `IAddressTagJudgement` with its time as the
 * ISO string JSON delivers it in. An automatic `change` entry is typed with
 * only the fields the tab reads, because the expiry dates inside it arrive as
 * strings and its `reasoning` already states them.
 */
export interface IAddressTagJudgementView extends Omit<IAddressTagJudgement, 'createdAt' | 'change'> {
    /** What happened to the tag, on an entry recorded automatically. */
    change?: Pick<IAddressTagRecordedChange, 'kind' | 'claim'>;
    /** ISO timestamp of when the entry was written. */
    createdAt: string;
}

/** Wire shape of one page of an address's judgement ledger. */
export interface IAddressTagJudgementPageView {
    /** The address read, in base58. */
    address: string;
    /** The entries on this page, newest first. */
    judgements: IAddressTagJudgementView[];
    /** Every entry matching the query. */
    total: number;
    /** For each entry on the page that a later one revised, the ids of the revising entries. */
    supersededBy: Record<string, string[]>;
}

/**
 * Read one page of an address's judgement ledger, newest first, for the
 * Judgements tab. Admin only.
 *
 * @param query - The address, an optional exact-tag filter, and the page window.
 * @returns The page, its total, and which of its entries were revised.
 */
export async function getAddressJudgements(query: { address: string; tag?: string; limit?: number; skip?: number }): Promise<IAddressTagJudgementPageView> {
    const params = new URLSearchParams({ address: query.address });
    if (query.tag) params.set('tag', query.tag);
    if (query.limit !== undefined) params.set('limit', String(query.limit));
    if (query.skip !== undefined) params.set('skip', String(query.skip));
    const data = await parse<{ page: IAddressTagJudgementPageView }>(
        await fetch(`${BASE}/judgements?${params.toString()}`),
        'load address judgements'
    );
    return data.page;
}

/**
 * Append a judgement written by the signed-in admin. Entries are permanent;
 * revise one by appending another that lists it in `supersedes`.
 *
 * @param input - The judgement to record.
 * @returns The stored entry with its id, author, and time.
 */
export async function appendAddressJudgement(input: IAddressTagJudgementInput): Promise<IAddressTagJudgementView> {
    const data = await parse<{ judgement: IAddressTagJudgementView }>(
        await fetch(`${BASE}/judgements`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(input)
        }),
        'record address judgement'
    );
    return data.judgement;
}

/**
 * Write ingestion settings, including the write-only Chainalysis key.
 *
 * @param update - Partial update; omitted fields are left untouched.
 * @returns The settings after the update, key redacted as always.
 */
export async function updateAddressTagsSettings(update: IAddressTagsSettingsUpdateView): Promise<IAddressTagsSettingsView> {
    const data = await parse<{ settings: IAddressTagsSettingsView }>(
        await fetch(`${BASE}/settings`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(update)
        }),
        'update address-tags settings'
    );
    return data.settings;
}
