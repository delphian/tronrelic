/**
 * @fileoverview Published contract for the address-tags module.
 *
 * Address tags attach short free-text labels to TRON wallet addresses so any
 * surface (UI, AI tools, sinks) can annotate and look up addresses through one
 * shared vocabulary. The service is the single authority over tag storage —
 * every API, tool, or sink is a thin wrapper around these methods, which is why
 * the contract lives in the types package rather than in core: consumers couple
 * to this interface via the service registry (`'address-tags'`), never to the
 * implementation.
 */

import type { IAddressTagCreateInput } from './IAddressTagCreateInput.js';
import type { IAddressTagDefinition } from './IAddressTagDefinition.js';
import type { IAddressTagDefinitionSyncResult } from './IAddressTagDefinitionSyncResult.js';
import type { IAddressTagManualExpiry } from './IAddressTagManualExpiry.js';
import type { IAddressTagPrefixQuery } from './IAddressTagPrefixQuery.js';
import type { IAddressTagSourceDefinition } from './IAddressTagSourceDefinition.js';

/**
 * The identity of one tag assignment — a `(address, tag)` pair. Used both as
 * the stored record's key and as the input shape for create/delete calls.
 */
export interface IAddressTagPair {
    /** TRON wallet address (base58) the tag is attached to. */
    address: string;
    /**
     * Free-text tag attached to the address: 1–64 characters after trimming,
     * and may not contain a comma. The comma is reserved as the delimiter in
     * the HTTP read surface's `?tags=x,y` array encoding, so a comma-bearing
     * tag would be stored but never retrievable. Tag text starting with a
     * reserved machine-source prefix (`ofac:`, `usdt:`, `chainalysis:`,
     * `exchange:`, `bridge:`, `dex:`) is rejected on the human write paths so
     * an operator cannot impersonate an ingestion source; only `syncSource`
     * may write those. Writes that violate any rule throw rather than silently
     * normalizing.
     */
    tag: string;
}

/**
 * One machine source's element inside a tag assignment's provenance array.
 * Each element records that a named external source (a sanctions list, a
 * freeze feed, a screening API) asserted this `(address, tag)` pair, when it
 * last confirmed it, and — via `withdrawnAt` — whether it has since stopped
 * asserting it. Withdrawal is soft: the element stays for audit rather than
 * being removed, because a bare tag with no citation is exactly the state the
 * provenance work exists to prevent.
 */
export interface IAddressTagSource {
    /** Source identifier, e.g. 'ofac-sdn', 'usdt-blacklist', 'stablecoin-scanner', 'chainalysis'. */
    id: string;
    /**
     * Source-native reference making the assertion citable — an OFAC entity
     * uid, or the transaction hash that froze the address.
     */
    ref?: string;
    /** Citable link a UI can surface next to the tag. */
    url?: string;
    /**
     * The time of the newest evidence this source has seen that the
     * assertion is true, such as the fetch that found an address still on a
     * published list or the transaction that showed it acting in a role.
     * Never moves backwards, and never moves because a source repeated an
     * assertion from its own stored state.
     */
    observedAt: Date;
    /**
     * Days after `observedAt` at which the element expires and is withdrawn,
     * when the source set one. Absent means the element never expires on its
     * own.
     */
    expiresAfterDays?: number;
    /**
     * Set when this source stopped asserting the pair. An element with this
     * field no longer contributes to the document's liveness.
     */
    withdrawnAt?: Date;
}

/**
 * A stored tag assignment as returned by every read and mutation method,
 * extending the pair with bookkeeping timestamps and provenance. A human and
 * a machine source can independently assert the same pair, so the human claim
 * is an explicit `manual` flag rather than "sources absent" — deleting the
 * document when a source withdraws would otherwise take the operator's tag
 * with it.
 */
export interface IAddressTag extends IAddressTagPair {
    /** When this assignment was first created. */
    createdAt: Date;
    /** When this assignment was last modified (rename). */
    updatedAt: Date;
    /** True when a human asserted this tag (independent of any sources). */
    manual: boolean;
    /**
     * When the human claim expires. Absent when it never does, and always
     * absent when `manual` is false.
     */
    manualExpiry?: IAddressTagManualExpiry;
    /**
     * Denormalized liveness, recomputed on every write: true when `manual` is
     * true or any element of `sources` has no `withdrawnAt`. Kept as a stored
     * boolean so read paths filter with a plain indexed equality instead of
     * each repeating an `$elemMatch` over the sources array.
     */
    active: boolean;
    /** Every machine source that has asserted this pair, withdrawn or live. */
    sources: IAddressTagSource[];
}

/**
 * One rename instruction: replace `oldTag` with `newTag` on `address`. This is
 * the "old → new kv pair" exception to the array-of-pairs shape — an update
 * needs both sides of the change to be expressible.
 */
export interface IAddressTagRename {
    /** TRON wallet address whose tag is being renamed. */
    address: string;
    /** Existing tag value to replace. */
    oldTag: string;
    /** Replacement tag value. */
    newTag: string;
}

/**
 * Options for enumerating the distinct tag vocabulary, e.g. to feed a picker
 * or autocomplete surface.
 */
export interface IAddressTagListQuery {
    /** Case-sensitive prefix filter on the tag text. */
    prefix?: string;
    /** Maximum number of distinct tags to return. */
    limit?: number;
}

/**
 * Paged search over stored assignments for management surfaces (the
 * `/system/address-tags` table). Distinct from `listTags`, which enumerates
 * only the distinct tag vocabulary.
 */
export interface IAddressTagSearchQuery {
    /** Case-insensitive substring matched against both address and tag. */
    search?: string;
    /** Maximum number of assignments to return. */
    limit?: number;
    /** Number of assignments to skip (pagination offset). */
    skip?: number;
}

/**
 * Every tag attached to one address, returned by the address-oriented search
 * management surfaces use. Grouping happens in the service rather than in each
 * caller because paging must advance by *address* — a caller that grouped a
 * page of flat assignments itself would split an address whose tags straddle
 * the page boundary, showing the same address twice with partial tag lists.
 */
export interface IAddressTagGroup {
    /** TRON wallet address the tags belong to. */
    address: string;
    /** Every stored assignment on this address, ordered by tag. */
    tags: IAddressTag[];
    /** Most recent `updatedAt` across the address's tags. */
    updatedAt: Date;
}

/**
 * How many addresses carry one tag value. This is the unit the vocabulary
 * summary is built from — `listTags` answers "which tags exist" and this
 * answers "how much of the collection each one accounts for", which is what an
 * operator needs before deciding a tag is a typo, a duplicate, or dead weight.
 *
 * Because storage holds exactly one document per `(address, tag)` pair, the
 * count of live assignments for a tag *is* the number of distinct addresses
 * carrying it. There is no separate assignment-versus-address figure per tag.
 */
export interface IAddressTagCount {
    /** The tag text being counted. */
    tag: string;
    /** How many distinct addresses currently carry this tag, live only. */
    addresses: number;
}

/**
 * Options for the vocabulary summary.
 */
export interface IAddressTagSummaryQuery {
    /**
     * How many tag rows to return, taken from the most-used end. The summary
     * still reports `totalTags` for the whole vocabulary, so a caller that
     * truncates can say how much it left out instead of implying it showed
     * everything.
     */
    limit?: number;
}

/**
 * The tag vocabulary with its usage counts, plus the collection-wide totals a
 * management surface leads with.
 *
 * The totals are deliberately not derivable from `tags`: summing `addresses`
 * over the rows counts an address once per tag it carries, and the rows may be
 * truncated by `limit`. Reading them off this object instead of recomputing
 * them client-side is what keeps a truncated list from reporting wrong totals.
 */
export interface IAddressTagSummary {
    /**
     * Tag counts ordered by `addresses` descending, then by tag text ascending
     * so equal counts have a stable order rather than shuffling between calls.
     */
    tags: IAddressTagCount[];
    /** Distinct live tag values in the whole collection, before any truncation. */
    totalTags: number;
    /** Distinct addresses carrying at least one live tag. */
    totalAddresses: number;
    /** Live `(address, tag)` assignments in total. */
    totalAssignments: number;
}

/**
 * One assertion a source is making about an address at fetch time. This is
 * the ingestion-side input shape: the source's fetcher turns its raw feed
 * into these, and `syncSource` reconciles them against stored provenance.
 */
export interface IAddressTagAssertion {
    /** TRON wallet address (base58) the source is asserting about. */
    address: string;
    /** Exact tag text the source asserts, e.g. 'ofac:sdn'. */
    tag: string;
    /** Source-native citation reference (entity uid, freezing tx hash). */
    ref?: string;
    /** Citable link backing the assertion. */
    url?: string;
    /**
     * When the source saw the evidence behind this assertion. A source that
     * re-asserts from its own stored state, rather than from a fresh look at
     * the world, must pass the date of the evidence it holds, or the tag
     * would read as newly observed. Absent means the evidence is being seen
     * now, as when a feed has just been fetched. Never more than a few
     * minutes in the future.
     */
    observedAt?: Date;
    /**
     * Days after the element's `observedAt` at which it expires and is
     * withdrawn, a whole number from 1 to 3650. Every assertion states the
     * source's current setting, so leaving it out clears any expiry stored
     * earlier.
     */
    expiresAfterDays?: number;
}

/**
 * What one reconcile pass actually changed, for logging and the admin source
 * status surface. Without these counts a silently failing feed is
 * indistinguishable from a clean one.
 */
export interface IAddressTagSyncResult {
    /** The source id the pass ran for. */
    source: string;
    /** Assertions that created a document or joined an existing one. */
    added: number;
    /** Assertions already present whose element was re-confirmed. */
    refreshed: number;
    /** Stored assertions this pass stamped as withdrawn. */
    withdrawn: number;
    /** Assertions that failed validation; logged with the offending value. */
    rejected: number;
    /**
     * Assertions not applied because their newest observation is already
     * older than their expiry allows. A live element among them is withdrawn
     * and counted in `withdrawn` as well, so an old date can never bring an
     * expired tag back.
     */
    expired: number;
}

/**
 * What one tag-wide delete did, for the admin page and the log line. The
 * operator asked to remove a tag from everywhere it appears, so the answer
 * has to say how many addresses carried it, how many of those lost the
 * human claim, and which addresses were touched, so the page can refresh
 * every chip showing one of them.
 */
export interface IAddressTagDeleteByTagResult {
    /** The tag values the call acted on, trimmed and deduplicated. */
    tags: string[];
    /** Live `(address, tag)` assignments that carried one of the tags. */
    matched: number;
    /**
     * Assignments the call took effect on: documents deleted plus documents
     * whose `manual` flag was cleared. A pair only a machine source asserts
     * is matched but not counted here, because there was no human claim to
     * clear.
     */
    deleted: number;
    /**
     * Matched assignments still live after the call, because a machine source
     * that has not withdrawn still asserts them. Those addresses keep the tag,
     * so `matched - retained` is how many actually stopped carrying it. Do not
     * work that figure out from `deleted`: a pair holding both a human claim
     * and a live source is counted in `deleted` and here.
     */
    retained: number;
    /** Every address that carried one of the tags, so a caller can refresh them. */
    addresses: string[];
}

/**
 * Central CRUD authority for text tags on TRON wallet addresses. All methods
 * accept and return arrays so callers batch naturally; single-item calls are
 * just one-element arrays. Authorization is the caller's responsibility — the
 * service trusts its inputs, and the HTTP layer gates reads to registered
 * users and mutations to admins.
 *
 * Every write validates its addresses and tags and throws on the first bad
 * entry, so a batch is all-or-nothing at the validation boundary. See
 * {@link IAddressTagPair.tag} for the tag constraints a caller must satisfy.
 */
export interface IAddressTagService {
    /**
     * Create tag assignments. Existing `(address, tag)` pairs are skipped
     * rather than erroring so batch creates are idempotent.
     *
     * Any tag may be given an expiry, after which the human claim is
     * withdrawn. Naming one on a pair a human already claims sets, renews, or
     * (with null) removes that claim's expiry; the evidence date never moves
     * backwards. An expiry that has already passed is refused.
     *
     * @param tags - The pairs to create, each with an optional expiry; each is
     *               validated and normalized.
     * @param actor - Who is making the change, recorded on the mutation's log
     *                line so an operator can tell which admin edited a tag: a
     *                Better Auth user id, or a `system:<name>` stand-in such as
     *                `system:service-token`. Optional so a caller with no one
     *                behind it still works; the log then records `unattributed`.
     * @returns The stored records for every pair now present (created or pre-existing).
     */
    createTags(tags: IAddressTagCreateInput[], actor?: string): Promise<IAddressTag[]>;

    /**
     * Look up all tags attached to any of the given addresses.
     *
     * @param addresses - Addresses to resolve; unknown addresses simply contribute nothing.
     * @returns Every stored assignment whose address is in the input.
     */
    getTagsByAddresses(addresses: string[]): Promise<IAddressTag[]>;

    /**
     * Reverse lookup: all assignments carrying any of the given tags.
     *
     * @param tags - Tag values to resolve; unknown tags simply contribute nothing.
     * @returns Every stored assignment whose tag is in the input.
     */
    getAddressesByTags(tags: string[]): Promise<IAddressTag[]>;

    /**
     * Reverse lookup by the start of a tag: the live assignments whose tag
     * begins with the prefix, such as every `market:catfee:` role tag.
     *
     * Unlike the exact lookup this one is capped, because a short prefix can
     * match a whole source's holdings. A caller that receives `limit`
     * assignments should treat the answer as possibly incomplete.
     *
     * @param query - The prefix and the most assignments to return.
     * @returns Matching live assignments, ordered by tag then address.
     */
    getAddressesByTagPrefix(query: IAddressTagPrefixQuery): Promise<IAddressTag[]>;

    /**
     * Every assignment one machine source currently asserts, whatever the
     * tag text. A source that publishes tags through `syncSource` needs this
     * to find what it holds before withdrawing what it no longer wants,
     * without keeping its own list of the tag texts it has used.
     *
     * An assignment is included only while the source's own element on it is
     * not withdrawn. Assignments another source or a human asserts are not
     * included unless this source asserts them too, and each returned record
     * still carries every source element, not only this one's.
     *
     * @param source - The source id, as passed to `syncSource`.
     * @returns The source's live assignments, ordered by address then tag.
     */
    getTagsBySource(source: string): Promise<IAddressTag[]>;

    /**
     * Enumerate the distinct tag vocabulary, optionally prefix-filtered, for
     * pickers and autocomplete.
     *
     * @param query - Optional prefix and limit constraints.
     * @returns Distinct tag values in ascending order.
     */
    listTags(query?: IAddressTagListQuery): Promise<string[]>;

    /**
     * Summarize the whole live vocabulary: every tag with the number of
     * addresses carrying it, plus the collection-wide totals.
     *
     * Distinct from `listTags`, which returns tag text alone for pickers. A
     * management surface needs the counts as well, because a tag's usage is
     * what tells an operator whether it is a real category, a one-off typo, or
     * a duplicate of a tag spelled slightly differently.
     *
     * Unlike the search methods this one is not paged. It scans the live
     * collection to group it, so treat it as a management read rather than
     * something to call per request on a hot path.
     *
     * @param query - Optional cap on how many tag rows come back; the totals
     *                always describe the whole collection regardless.
     * @returns The counted vocabulary and the collection-wide totals.
     */
    getTagSummary(query?: IAddressTagSummaryQuery): Promise<IAddressTagSummary>;

    /**
     * Paged search over all stored assignments for management surfaces.
     *
     * @param query - Optional substring filter and pagination window.
     * @returns Matching assignments ordered by address then tag.
     */
    searchTags(query?: IAddressTagSearchQuery): Promise<IAddressTag[]>;

    /**
     * Paged search that returns one entry per *address* with every tag on that
     * address attached, for management tables that present an address as a
     * single row. An address qualifies when any of its assignments matches the
     * search text, but the returned group always carries the address's full tag
     * list — so searching a tag shows what else that address is labelled with.
     *
     * `limit` and `skip` count addresses, not assignments, so a page never
     * splits an address's tags.
     *
     * @param query - Optional substring filter and address-wise pagination window.
     * @returns Matching addresses in ascending order, each with its full tag list.
     */
    searchAddresses(query?: IAddressTagSearchQuery): Promise<IAddressTagGroup[]>;

    /**
     * Rename tags in place. Each instruction replaces `oldTag` with `newTag`
     * on one address; a missing `(address, oldTag)` pair is skipped, and a
     * rename that collides with an existing `(address, newTag)` pair collapses
     * into it (the old record is removed). A human claim keeps its expiry
     * through a rename, unless a human already claims the new tag, whose own
     * claim then stands unchanged.
     *
     * @param renames - The rename instructions to apply.
     * @param actor - Who is making the change, recorded on the log line; see
     *                {@link IAddressTagService.createTags} for the id forms.
     * @returns The stored records now present under each instruction's new tag.
     */
    updateTags(renames: IAddressTagRename[], actor?: string): Promise<IAddressTag[]>;

    /**
     * Delete tag assignments. A document that also carries machine sources is
     * not removed — the human claim (`manual`) is cleared and `active`
     * recomputed instead, because an admin removing their own tag does not
     * revoke an external source's assertion.
     *
     * @param tags - The exact `(address, tag)` pairs to remove; missing pairs are ignored.
     * @param actor - Who is making the change, recorded on the log line; see
     *                {@link IAddressTagService.createTags} for the id forms.
     * @returns The number of assignments the call took effect on (documents
     *          deleted plus documents whose `manual` flag was cleared).
     */
    deleteTags(tags: IAddressTagPair[], actor?: string): Promise<number>;

    /**
     * Remove one or more tags from every address that carries them, with the
     * same per-pair semantics as {@link IAddressTagService.deleteTags}: a
     * document only a human asserts is removed, and a document a machine
     * source also asserts keeps the source's claim and only loses the human
     * one. Exists so an operator retiring a tag does not have to collect its
     * pairs by hand and send them in batches, and so the whole retirement is
     * one audited action.
     *
     * A reserved machine-source tag is refused, as on every human write path.
     *
     * @param tags - The exact tag values to remove everywhere; unknown tags simply match nothing.
     * @param actor - Who is making the change, recorded on the log line; see
     *                {@link IAddressTagService.createTags} for the id forms.
     * @returns How many assignments carried the tags, how many the call took
     *          effect on, how many kept the tag through a machine source, and
     *          the addresses touched.
     */
    deleteTagsByTag(tags: string[], actor?: string): Promise<IAddressTagDeleteByTagResult>;

    /**
     * Reconcile one machine source's assertions against stored provenance.
     * This is the only write path that touches `sources` elements, and it only
     * ever touches elements whose `id` matches the source it was called for —
     * it cannot see or remove a human tag, and the human-facing mutations
     * cannot touch a source's elements.
     *
     * In `'snapshot'` mode the assertions are the source's complete current
     * state: anything the source holds that is missing from the batch is
     * soft-withdrawn (its element gains `withdrawnAt`; the document stays for
     * audit). A snapshot far smaller than the source's current holdings is
     * refused rather than applied, so a truncated or empty feed download can
     * never be read as "everything was delisted". In `'delta'` mode only the
     * given changes are applied: `assertions` are added or re-confirmed,
     * `withdrawn` entries are soft-withdrawn, and unmentioned tags are left
     * alone.
     *
     * Invalid assertions are counted as `rejected` and skipped rather than
     * failing the batch, since one malformed feed row must not block the rest
     * of a sanctions update.
     *
     * An element's `observedAt` becomes the newer of the stored date and the
     * assertion's own `observedAt` (or now, when the assertion carries none);
     * a withdrawn element being asserted again takes the assertion's date. An
     * assertion whose resulting date is already past its `expiresAfterDays`
     * is counted as `expired` and not applied, and a live element it names
     * is withdrawn, so an old date can never bring an expired tag back.
     *
     * @param source - The source id whose elements this pass may touch.
     * @param assertions - What the source currently asserts (snapshot) or the
     *                     additions/re-confirmations to apply (delta).
     * @param mode - `'snapshot'` diffs and withdraws the missing; `'delta'`
     *               applies only what it was given.
     * @param withdrawn - Delta mode only: assertions the source explicitly
     *                    revoked (e.g. blacklist-removal events). Ignored in
     *                    snapshot mode, where withdrawal is the set difference.
     * @returns Counts of what the pass changed, for logging and status surfaces.
     */
    syncSource(
        source: string,
        assertions: IAddressTagAssertion[],
        mode: 'snapshot' | 'delta',
        withdrawn?: IAddressTagAssertion[]
    ): Promise<IAddressTagSyncResult>;

    /**
     * Replace everything one machine source says its tags mean.
     *
     * The definitions are the source's complete current set: a stored
     * definition the batch does not repeat is removed, so a source that stops
     * writing a tag stops explaining it too, and an empty batch clears the
     * source's definitions. Only this source's definitions are touched.
     *
     * Invalid definitions, and a second definition of a tag already in the
     * batch, are counted as `rejected` and skipped rather than failing the
     * batch, the same as `syncSource` does with assertions.
     *
     * @param source - The source id, as passed to `syncSource`.
     * @param definitions - What each tag the source writes means.
     * @returns Counts of what the pass changed, for the source's log line.
     */
    syncDefinitions(source: string, definitions: IAddressTagDefinition[]): Promise<IAddressTagDefinitionSyncResult>;

    /**
     * Look up what the sources that define them say the given tags mean.
     *
     * A tag may be defined by more than one source, so each result names its
     * source. A reader should show a meaning only beside an assignment that
     * source still asserts, because a definition explains the source's own
     * claim and nothing a human or another source wrote.
     *
     * @param tags - Tag values to look up; an undefined tag simply contributes nothing.
     * @returns Every stored definition of the given tags, ordered by tag then source.
     */
    getTagDefinitions(tags: string[]): Promise<IAddressTagSourceDefinition[]>;
}
