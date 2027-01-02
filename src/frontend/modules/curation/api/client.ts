/**
 * @fileoverview Admin API client for the central curation queue.
 *
 * Thin fetch wrappers over `/api/admin/system/curation/*`. Same-origin calls
 * carry the Better Auth session cookie automatically, which the backend's
 * `requireAdmin` middleware consults — no token plumbing here. Every function
 * throws on a non-2xx response so callers surface the failure in the UI.
 */

import type {
    CurationDecision,
    IContentChangeSet,
    ICurationPreview,
    ICurationHistoryTypeOption,
    ICurationSinkChoices,
    ICurationSinkOutcome,
    ICurationSinkSelection
} from '@/types';

/** Base path for every curation admin endpoint. */
const BASE = '/api/admin/system/curation';

export type {
    CurationDecision,
    ICurationEligibleSink,
    ICurationHistoryTypeOption,
    ICurationSinkChoices,
    ICurationSinkOutcome,
    ICurationSinkSelection
} from '@/types';
export { CURATION_DECISIONS } from '@/types';

/**
 * Parse a fetch response, throwing a descriptive error on a non-2xx status so
 * the caller can surface it. Mirrors the shared admin-client pattern.
 *
 * @param response - The fetch response.
 * @param what - A short verb phrase naming the action, for the error message.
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
 * One held item in the central curation queue, as returned by `GET /curations`.
 * Mirrors the backend's serialized envelope (dates as ISO strings); `preview` is
 * the content-agnostic descriptor the queue renders, and `ref` is the owning
 * type's opaque pointer (used by an inline editor to address its own record).
 */
export interface ICurationItemView {
    id: string;
    typeId: string;
    providerId: string;
    ref: Record<string, unknown>;
    preview: ICurationPreview;
    /**
     * What a decided item changed compared with the version live when it was
     * decided, frozen into the record. Absent on pending items, which load
     * their comparison live with `getCurationChanges`.
     */
    changes?: IContentChangeSet;
    status: string;
    source?: string;
    createdAt: string;
    decidedAt?: string;
    decidedBy?: string;
    /** Why a `dismissed` item was closed; absent on every other status. */
    dismissReason?: string;
    sinks?: ICurationSinkOutcome[];
    /**
     * Whether the owning type is registered. Sent only for pending items; when
     * false the item can only be dismissed, because approve and reject need the
     * owner to commit.
     */
    ownerAvailable?: boolean;
}

/**
 * List pending items in the central curation queue, newest first.
 *
 * @returns The pending curation envelopes.
 */
export async function listCurations(): Promise<ICurationItemView[]> {
    const data = await parse<{ curations: ICurationItemView[] }>(await fetch(`${BASE}/curations`), 'load curation queue');
    return data.curations;
}

/**
 * Decided items the History tab shows per page. The backend allows up to 100;
 * 25 keeps a page of two-line rows within about two screens.
 */
export const CURATION_HISTORY_PAGE_SIZE = 25;

/** One page of the curation history, as `GET /curations/history` returns it. */
export interface ICurationHistoryPageView {
    /** The page of decided items, newest decision first. */
    curations: ICurationItemView[];
    /** Decided items matching the filters across every page, for the pager. */
    total: number;
    /** Every content type with a decided item, sorted by label, for the type filter. */
    types: ICurationHistoryTypeOption[];
}

/**
 * List one page of closed curation items (approved/rejected/dismissed), most
 * recent decision first. The pending queue answers "what needs me now?"; this
 * answers "what was decided, when, and by whom?" — the records persist after a
 * decision, and the history is paged and filtered on the server because it is
 * never pruned.
 *
 * @param page - The page to load, counting from 1.
 * @param decision - Only items closed with this status; blank for every decision.
 * @param typeId - Only items of this content type; blank for every type.
 * @returns The page, its total, and the type filter's options.
 */
export async function listCurationHistory(page: number, decision: CurationDecision | '', typeId: string): Promise<ICurationHistoryPageView> {
    const params = new URLSearchParams({
        limit: String(CURATION_HISTORY_PAGE_SIZE),
        skip: String((page - 1) * CURATION_HISTORY_PAGE_SIZE)
    });
    if (decision) {
        params.set('decision', decision);
    }
    if (typeId) {
        params.set('typeId', typeId);
    }
    return parse<ICurationHistoryPageView>(await fetch(`${BASE}/curations/history?${params}`), 'load curation history');
}

/**
 * Fetch the count of pending curation items, for the header badge.
 *
 * @returns The pending count.
 */
export async function getCurationsCount(): Promise<number> {
    const data = await parse<{ count: number }>(await fetch(`${BASE}/curations/count`), 'load curation count');
    return data.count;
}

/**
 * Apply an inline edit to a held curation item before deciding it. The patch is
 * generic (today just `body`); the owning type maps it onto its record and
 * validates it, so a rejected edit surfaces as a thrown error here.
 *
 * @param id - The curation envelope id.
 * @param patch - The generic edit (e.g. replacement body text).
 * @returns Resolves when the edit is applied.
 */
export async function editCuration(id: string, patch: { body: string }): Promise<void> {
    await parse(await fetch(`${BASE}/curations/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch)
    }), 'edit curation item');
}

/**
 * Approve a held curation item, committing it through its owning type. When the
 * item's type publishes to sinks, the curator's selected publish sinks ride along
 * and the backend fans the approved content out to each. Omitting `sinks` is the
 * classic single-effect approval, so the no-body POST is preserved for items
 * without a picker.
 *
 * @param id - The curation envelope id.
 * @param sinks - The curator-selected publish sinks, if any.
 * @returns Resolves when the item resolves.
 */
export async function approveCuration(id: string, sinks?: ICurationSinkSelection[]): Promise<void> {
    const hasSinks = sinks !== undefined && sinks.length > 0;
    const init: RequestInit = hasSinks
        ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sinks }) }
        : { method: 'POST' };
    await parse(await fetch(`${BASE}/curations/${encodeURIComponent(id)}/approve`, init), 'approve curation item');
}

/**
 * Load what a pending item changes compared with the version that is live now.
 * Fetched for the one item a curator opens rather than with the queue, because
 * a change set carries both versions of the text.
 *
 * @param id - The pending curation envelope id.
 * @returns The change set, or null when the item's type cannot compare
 *   versions (an older curation type) or the comparison failed.
 */
export async function getCurationChanges(id: string): Promise<IContentChangeSet | null> {
    const data = await parse<{ changes: IContentChangeSet | null }>(
        await fetch(`${BASE}/curations/${encodeURIComponent(id)}/changes`),
        'load curation changes'
    );
    return data.changes;
}

/**
 * List the publish sinks the content router admits for a pending item — the data
 * behind the sink picker. The list is empty when the item's type does not
 * publish to sinks, nothing is eligible, or the item is already live, so the
 * caller renders no picker. `updatesLiveItem` marks the last case, so the caller
 * can say that approving sends nothing. Each entry flags whether standing policy
 * pre-selects it.
 *
 * @param id - The pending curation envelope id.
 * @returns The eligible publish sinks, and whether the item is already live.
 */
export async function getSinkChoices(id: string): Promise<ICurationSinkChoices> {
    return parse<ICurationSinkChoices>(
        await fetch(`${BASE}/curations/${encodeURIComponent(id)}/sinks`),
        'load curation sinks'
    );
}

/**
 * Save the standing default sinks for the item's content type — the subset the
 * picker pre-checks on future items of that type. Lets an operator redirect a
 * type's default sinks as policy data without a code change.
 *
 * @param id - A curation envelope id; the backend resolves its content type.
 * @param sinkIds - The sink ids to pre-select by default.
 * @returns Resolves when the defaults are saved.
 */
export async function setSinkDefaults(id: string, sinkIds: string[]): Promise<void> {
    await parse(await fetch(`${BASE}/curations/${encodeURIComponent(id)}/sinks/defaults`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sinkIds })
    }), 'set curation sink defaults');
}

/**
 * Reject a held curation item, discarding it through its owning type.
 *
 * @param id - The curation envelope id.
 * @returns Resolves when the item resolves.
 */
export async function rejectCuration(id: string): Promise<void> {
    await parse(await fetch(`${BASE}/curations/${encodeURIComponent(id)}/reject`, { method: 'POST' }), 'reject curation item');
}

/**
 * Close a held item whose owning provider is gone, so it leaves the queue
 * without calling the missing owner. The backend refuses this with a 409 while
 * the owner is registered, which surfaces here as a thrown error.
 *
 * @param id - The curation envelope id.
 * @returns Resolves when the item is dismissed.
 */
export async function dismissCuration(id: string): Promise<void> {
    await parse(await fetch(`${BASE}/curations/${encodeURIComponent(id)}/dismiss`, { method: 'POST' }), 'dismiss curation item');
}
