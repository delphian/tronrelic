/**
 * @fileoverview The address-tag service — the single authority over text tags
 * on TRON wallet addresses.
 *
 * Every surface (REST, admin UI, AI tools) is a thin wrapper around this
 * service; business logic (validation, normalization, idempotent batch
 * semantics, rename collision collapse) lives only here so all wrappers behave
 * identically. Published on the service registry as `'address-tags'`.
 * Authorization is the caller's responsibility — the HTTP layer leaves the
 * per-address reads public, puts a login on the reverse lookup, and gates
 * mutations to admins; this service trusts its inputs' provenance but still
 * validates their shape.
 *
 * Storage is MongoDB (`module_address-tags_tags`), one document per
 * `(address, tag)` assignment, unique-indexed on the pair. Mongo is chosen
 * over ClickHouse because tags are a mutable CRUD entity set, not an
 * append-only analytics stream.
 *
 * That collection holds only the current state, so every write path also
 * records what it changed through the injected change recorder, which keeps a
 * permanent entry in the address's ledger.
 */

import type {
    IAddressTag,
    IAddressTagAssertion,
    IAddressTagCount,
    IAddressTagCreateInput,
    IAddressTagDefinition,
    IAddressTagDefinitionSyncResult,
    IAddressTagDeleteByTagResult,
    IAddressTagGroup,
    IAddressTagJudgementAuthor,
    IAddressTagListQuery,
    IAddressTagManualExpiry,
    IAddressTagPair,
    IAddressTagPrefixQuery,
    IAddressTagRecordedChange,
    IAddressTagRename,
    IAddressTagSearchQuery,
    IAddressTagService,
    IAddressTagSource,
    IAddressTagSourceDefinition,
    IAddressTagSummary,
    IAddressTagSummaryQuery,
    IAddressTagSyncResult,
    IDatabaseService,
    ISystemLogService
} from '@/types';
import { ADDRESS_TAG_BATCH_LIMIT } from '@/types';
import { AddressTagDefinitionStore } from './AddressTagDefinitionStore.js';
import { MANUAL_CLAIM } from './describeRecordedChange.js';
import type { IAddressTagChangeRecorder } from './IAddressTagChangeRecorder.js';
import { hasExpired, requireExpiryDays, requireManualExpiry, requireObservedAt } from './requireManualExpiry.js';
import { RESERVED_TAG_PREFIXES, requireTagText } from './requireTagText.js';

/** Physical collection name, following the `module_{id}_{collection}` convention. */
export const ADDRESS_TAGS_COLLECTION = 'module_address-tags_tags';

// Re-exported so existing importers of the reserved list keep one import path.
export { RESERVED_TAG_PREFIXES };

/** Base58 TRON address shape: 'T' followed by 33 base58 characters. */
const TRON_ADDRESS_PATTERN = /^T[1-9A-HJ-NP-Za-km-z]{33}$/;

/**
 * Recorded as the actor on a mutation log line when the caller named no one,
 * so a missing attribution reads as missing rather than as a blank field. The
 * MCP module records the same word for the same case.
 */
const UNATTRIBUTED_ACTOR = 'unattributed';

/**
 * Hard ceiling on batch sizes so one request cannot stall the collection.
 * Shared through `@/types` so in-process callers that look up more addresses
 * than this split their calls with `getTagsByAddressesInBatches` instead of
 * being refused.
 */
const MAX_BATCH = ADDRESS_TAG_BATCH_LIMIT;

/**
 * Longest tag meaning accepted. A meaning is returned beside every tag an AI
 * tool reports, so a long one costs context on every call; two or three
 * plain sentences fit well inside this.
 */
const MAX_MEANING_LENGTH = 500;

/**
 * How many pair writes a delete keeps in flight at once. A tag-wide delete
 * resolves its own pairs, so the set is bounded by how many addresses carry
 * the tag rather than by `MAX_BATCH`. Sending the writes in chunks keeps one
 * retirement from queuing an unbounded number of operations on the driver,
 * while still finishing in one wave per chunk rather than one per pair.
 */
const DELETE_WRITE_CONCURRENCY = 50;

/**
 * Recorded as the author of a change made because an expiry passed, so a
 * reader can tell it from a source or an admin deciding to remove the tag.
 */
const EXPIRY_AUTHOR_ID = 'system:expiry';

/** Default and maximum page sizes for vocabulary and search reads. */
const DEFAULT_LIST_LIMIT = 100;
const MAX_LIST_LIMIT = 1000;

/**
 * Stored document shape for one tag assignment. The provenance fields are
 * optional at the type level because documents written before the
 * `001_add_provenance_fields` migration lack them entirely; every write path
 * here sets them, and `toTag` defaults absent fields to the migration's
 * interpretation (a legacy document was typed by an admin, so it is a live
 * manual tag with no sources).
 */
interface IAddressTagDocument {
    address: string;
    tag: string;
    createdAt: Date;
    updatedAt: Date;
    /** True when a human asserted this tag. */
    manual?: boolean;
    /** When the human claim expires; absent when it never does. Removed along with the claim. */
    manualExpiry?: IAddressTagManualExpiry;
    /** Denormalized liveness: `manual`, or any source element not withdrawn. */
    active?: boolean;
    /** Machine sources that have asserted this pair, withdrawn or live. */
    sources?: IAddressTagSource[];
}

/**
 * One pair's outcome in a `createTags` batch, recorded on the
 * `Address tags created` log line so an operator reading `/system/logs` can
 * see exactly which assignments a create added, rather than only how many
 * pairs the request carried.
 */
interface IAddressTagCreateLogEntry {
    address: string;
    tag: string;
    /**
     * `created` — a new document was stored; `claimed` — a document only a
     * machine source asserted gained the human claim; `expiry-changed` — a
     * human already claimed the pair and its expiry was set, renewed, or
     * removed; `unchanged` — a human already claimed the pair.
     */
    outcome: 'created' | 'claimed' | 'expiry-changed' | 'unchanged';
    /** Claim flags on the document before this write, or null when it did not exist. */
    previous: { manual: boolean; active: boolean } | null;
    /** Human-claim flag written by the create; always true, recorded so the line states what was set. */
    manual: boolean;
    /** Liveness written by the create; always true because a human claim makes a tag live. */
    active: boolean;
    /** The human claim's expiry after the write, or null when it never expires. */
    manualExpiry: IAddressTagManualExpiry | null;
    /** When the pair was first stored, which is now for a `created` pair. */
    createdAt: Date;
    /** Machine source elements already on the document, which a create leaves untouched. */
    sources: IAddressTagSource[];
}

/**
 * One instruction's outcome in an `updateTags` batch, recorded on the
 * `Address tags renamed` log line. A rename can move a document in place,
 * move only the human claim, or do nothing, and the log has to say which,
 * because the old tag text survives the rename when a machine source still
 * cites it.
 */
interface IAddressTagRenameLogEntry {
    address: string;
    oldTag: string;
    newTag: string;
    /**
     * `renamed` — the document moved to the new tag in place;
     * `claim-moved` — the human claim moved to the new-tag document, because
     * that document already existed or the old document carries machine
     * sources; `skipped-missing` — no document held the old tag;
     * `skipped-same` — the old and new tag text were identical.
     */
    outcome: 'renamed' | 'claim-moved' | 'skipped-missing' | 'skipped-same';
    /** When the document now carrying the new tag was first stored; set when a write happened. */
    createdAt?: Date;
    /** Whether the new-tag document existed before the rename; set for `claim-moved`. */
    destinationExisted?: boolean;
    /** Machine source elements on the new-tag document; set for `claim-moved`. */
    destinationSources?: IAddressTagSource[];
    /** What happened to the old-tag document; set for `claim-moved`. */
    oldDocument?: 'deleted' | 'kept';
    /** Liveness of the old-tag document after its human claim was cleared; set for `claim-moved`. */
    oldDocumentActive?: boolean;
    /** Machine source elements that stay with the old tag text; set for `claim-moved`. */
    oldDocumentSources?: IAddressTagSource[];
}

/**
 * One pair's outcome in a `deleteTags` batch, recorded on the
 * `Address tags deleted` log line. A delete removes the document only when a
 * human claim is all it holds, so the log records whether the pair is gone or
 * still stored for a machine source's audit trail.
 */
interface IAddressTagDeleteLogEntry {
    address: string;
    tag: string;
    /**
     * `deleted` — the document held only the human claim and was removed;
     * `claim-cleared` — the human claim was removed and the document stays for
     * its machine sources; `no-human-claim` — only machine sources assert the
     * pair, so nothing a reader can see changed; `not-found` — no document held
     * the pair.
     */
    outcome: 'deleted' | 'claim-cleared' | 'no-human-claim' | 'not-found';
    /** When the pair was first stored; absent when it was not found. */
    createdAt?: Date;
    /** Liveness after the write; false for a deleted document, absent when not found. */
    active?: boolean;
    /** Machine source elements the document carried; absent when not found. */
    sources?: IAddressTagSource[];
}

/** Dependencies injected once at bootstrap. */
export interface IAddressTagServiceDependencies {
    /** Core database service; collection names are manually module-prefixed. */
    database: IDatabaseService;
    /** Module-scoped logger for mutation audit lines. */
    logger: ISystemLogService;
    /** Where every tag change is permanently recorded; the module passes its judgement ledger. */
    changeRecorder: IAddressTagChangeRecorder;
}

/**
 * Singleton implementation of the `IAddressTagService` contract.
 *
 * Follows the repo's `setDependencies()` / `getInstance()` singleton pattern:
 * the service is a public API with one shared state (the tags collection),
 * configured once at bootstrap and consumed as-is by every caller.
 */
export class AddressTagService implements IAddressTagService {
    private static instance: AddressTagService | null = null;

    private readonly database: IDatabaseService;
    private readonly logger: ISystemLogService;
    private readonly definitions: AddressTagDefinitionStore;
    private readonly changeRecorder: IAddressTagChangeRecorder;

    /** Private so construction can only happen through `setDependencies`, guaranteeing a single shared instance. */
    private constructor(deps: IAddressTagServiceDependencies) {
        this.database = deps.database;
        this.logger = deps.logger;
        this.changeRecorder = deps.changeRecorder;
        this.definitions = new AddressTagDefinitionStore(deps.database);
    }

    /**
     * Wire the singleton's dependencies. First call constructs the instance;
     * later calls are no-ops so tests and bootstrap cannot double-configure.
     *
     * @param deps - Bootstrap-wired collaborators.
     */
    public static setDependencies(deps: IAddressTagServiceDependencies): void {
        if (!AddressTagService.instance) {
            AddressTagService.instance = new AddressTagService(deps);
        }
    }

    /**
     * Retrieve the configured singleton.
     *
     * @returns The shared service instance.
     */
    public static getInstance(): AddressTagService {
        if (!AddressTagService.instance) {
            throw new Error('AddressTagService.setDependencies() must be called before getInstance()');
        }
        return AddressTagService.instance;
    }

    /**
     * Test-only reset so suites can re-wire fresh mocks between cases.
     */
    public static resetForTests(): void {
        AddressTagService.instance = null;
    }

    /**
     * Create the unique pair index, the reverse-lookup index, and the
     * per-source holdings index. Called from the module's `init()`; idempotent
     * by Mongo semantics.
     *
     * The reverse index folds `active` in after `tag` because one popular tag
     * can carry many addresses, so the liveness filter phase 1b adds must be
     * answerable from the index there. The address-led pair index stays
     * unwidened: an address carries a handful of tags at most, so filtering
     * `active` out of those few documents costs nothing. The multikey
     * `sources.id` index exists so a reconcile can load one source's holdings
     * without scanning the collection. The old `{ tag, address }` index is
     * dropped by the `001_add_provenance_fields` migration rather than here,
     * because index removal on a populated production collection belongs on
     * the operator's clock like every other migration. The definitions
     * collection's indexes are created here too, so one call covers the
     * module's storage.
     */
    public async ensureIndexes(): Promise<void> {
        await this.database.createIndex(ADDRESS_TAGS_COLLECTION, { address: 1, tag: 1 }, { unique: true });
        await this.database.createIndex(ADDRESS_TAGS_COLLECTION, { tag: 1, active: 1, address: 1 }, {});
        await this.database.createIndex(ADDRESS_TAGS_COLLECTION, { 'sources.id': 1, address: 1 }, {});
        // The expiry sweep looks only at documents carrying an element with
        // an expiry, which are a minority; the sparse index keeps the hourly
        // run from scanning every sanctions and freeze tag.
        await this.database.createIndex(ADDRESS_TAGS_COLLECTION, { 'sources.expiresAfterDays': 1 }, { sparse: true });
        await this.database.createIndex(ADDRESS_TAGS_COLLECTION, { 'manualExpiry.expiresAfterDays': 1 }, { sparse: true });
        await this.definitions.ensureIndexes();
    }

    /**
     * Count documents the `001_add_provenance_fields` migration has not yet
     * stamped. The module's `init()` logs an error naming that migration when
     * this is non-zero, because once the phase 1b liveness filter ships, a
     * collection with unstamped documents renders a blank tag surface that is
     * otherwise indistinguishable from an empty collection.
     *
     * @returns How many stored assignments still lack the `active` field.
     */
    public async countDocumentsMissingProvenance(): Promise<number> {
        const collection = this.database.getCollection<IAddressTagDocument>(ADDRESS_TAGS_COLLECTION);
        return collection.countDocuments({ active: { $exists: false } });
    }

    /** @inheritdoc */
    public async createTags(tags: IAddressTagCreateInput[], actor?: string): Promise<IAddressTag[]> {
        const now = new Date();
        const pairs = this.normalizePairs(tags);
        const requestedExpiries = this.normalizeExpiries(tags, now);
        let stored: IAddressTag[] = [];
        if (pairs.length > 0) {
            const collection = this.database.getCollection<IAddressTagDocument>(ADDRESS_TAGS_COLLECTION);
            // The stored state is read first only to resolve each expiry
            // against the evidence already held. It is not used to say what
            // changed, because another request can write between this read and
            // the writes below.
            const prior = await this.findPairDocuments(pairs);
            const priorByKey = new Map(prior.map((doc) => [this.pairKey(doc.address, doc.tag), doc]));
            const changes: IAddressTagCreateLogEntry[] = [];
            // Setting an expiry restores the claim and writes the expiry in one
            // update. In two, the hourly `expireManualClaims` could match the
            // old, passed expiry in between and delete the tag being renewed.
            // The update is conditional on the stored date rather than on the
            // snapshot read above, because an admin and a curation approval can
            // write one pair at once, and older evidence must not replace newer.
            for (const pair of pairs) {
                const key = this.pairKey(pair.address, pair.tag);
                const snapshot = priorByKey.get(key);
                const expiry = this.resolveManualExpiry(snapshot, requestedExpiries.get(key));
                // The pair as it stood immediately before the write, which the
                // write itself returns. The ledger entry is permanent, so it
                // must describe what this write did and not what the earlier
                // read suggested it would do.
                let existing: IAddressTagDocument | undefined;
                let expirySet = false;
                if (expiry) {
                    existing = await collection.findOneAndUpdate(
                        {
                            address: pair.address,
                            tag: pair.tag,
                            $or: [
                                { 'manualExpiry.observedAt': { $exists: false } },
                                { 'manualExpiry.observedAt': { $lte: expiry.observedAt } }
                            ]
                        },
                        { $set: { manual: true, active: true, updatedAt: now, manualExpiry: expiry } },
                        { returnDocument: 'before' }
                    ) ?? undefined;
                    expirySet = existing !== undefined;
                }
                if (!expirySet) {
                    // Reached when no expiry is being set, the pair is not
                    // stored, or its stored expiry rests on newer evidence.
                    // Timestamps, the empty sources array, and a new expiry ride
                    // $setOnInsert, so an existing assignment keeps its own and
                    // batch creates stay idempotent. The claim flags ride $set
                    // because a human is asserting the pair either way: if a
                    // machine source created the document first, the operator's
                    // claim must still be recorded, or a later source withdrawal
                    // would hide a tag a human typed. `manual: true` forces
                    // `active: true`, so the two are always written together.
                    // Naming an expiry counts as a change, so `updatedAt` moves;
                    // MongoDB refuses one path under both operators, which is
                    // why it sits in exactly one of them.
                    const movesUpdatedAt = Boolean(expiry) || (expiry === null && snapshot !== undefined);
                    existing = await collection.findOneAndUpdate(
                        { address: pair.address, tag: pair.tag },
                        {
                            $set: { manual: true, active: true, ...(movesUpdatedAt ? { updatedAt: now } : {}) },
                            ...(expiry === null ? { $unset: { manualExpiry: '' as const } } : {}),
                            $setOnInsert: {
                                ...pair,
                                createdAt: now,
                                sources: [],
                                ...(movesUpdatedAt ? {} : { updatedAt: now }),
                                ...(expiry ? { manualExpiry: expiry } : {})
                            }
                        },
                        { upsert: true, returnDocument: 'before' }
                    ) ?? undefined;
                }
                // A stored pair that refused the expiry keeps the one it has,
                // which rests on newer evidence. `undefined` tells
                // `describeCreate` that the expiry was left alone.
                const applied = expiry && !expirySet && existing ? undefined : expiry;
                const change = this.describeCreate(pair, existing, now, applied);
                changes.push(change);
                if (change.outcome !== 'unchanged') {
                    await this.recordChange(
                        pair.address,
                        change.outcome === 'expiry-changed'
                            ? { kind: 'expiry-changed', tag: pair.tag, claim: MANUAL_CLAIM, expiry: change.manualExpiry, previousExpiry: existing?.manualExpiry ?? null }
                            : { kind: 'added', tag: pair.tag, claim: MANUAL_CLAIM, expiry: change.manualExpiry },
                        this.humanAuthor(actor),
                        now
                    );
                }
            }
            this.logger.info({ actor: actor ?? UNATTRIBUTED_ACTOR, requested: pairs.length, changes }, 'Address tags created');
            stored = await this.findPairs(pairs);
        }
        return stored;
    }

    /** @inheritdoc */
    public async getTagsByAddresses(addresses: string[]): Promise<IAddressTag[]> {
        const cleaned = this.normalizeAddresses(addresses);
        if (cleaned.length === 0) {
            return [];
        }
        const collection = this.database.getCollection<IAddressTagDocument>(ADDRESS_TAGS_COLLECTION);
        // The `active: true` equality is the liveness filter (phase 1b): a
        // withdrawn machine tag stays stored for audit but must not surface.
        // It requires every document to carry the field — the 001 migration's
        // job — because an absent field fails the equality and the tag
        // silently vanishes.
        const docs = await collection.find({ address: { $in: cleaned }, active: true })
            .sort({ address: 1, tag: 1 })
            .toArray();
        return docs.map((doc) => this.toTag(doc));
    }

    /** @inheritdoc */
    public async getAddressesByTags(tags: string[]): Promise<IAddressTag[]> {
        const cleaned = this.normalizeTagValues(tags);
        if (cleaned.length === 0) {
            return [];
        }
        const collection = this.database.getCollection<IAddressTagDocument>(ADDRESS_TAGS_COLLECTION);
        // Liveness filter answered from the widened { tag, active, address }
        // index, since one popular tag can carry many addresses.
        const docs = await collection.find({ tag: { $in: cleaned }, active: true })
            .sort({ tag: 1, address: 1 })
            .toArray();
        return docs.map((doc) => this.toTag(doc));
    }

    /** @inheritdoc */
    public async getAddressesByTagPrefix(query: IAddressTagPrefixQuery): Promise<IAddressTag[]> {
        // The prefix passes the same shape check as a tag, so it can never
        // be longer than any stored tag or carry the delimiter `/by-tag`
        // splits on. Reserved prefixes are allowed: finding every address a
        // machine source tagged is the point of the lookup.
        const prefix = this.requireTag(query?.prefix, { allowReserved: true });
        const collection = this.database.getCollection<IAddressTagDocument>(ADDRESS_TAGS_COLLECTION);
        // A regex anchored with `^` and free of other special characters is
        // answered as a range scan on the `{ tag, active, address }` index,
        // the same index the exact lookup uses, so the cap bounds the read.
        const docs = await collection.find({ tag: { $regex: `^${escapeRegex(prefix)}` }, active: true })
            .sort({ tag: 1, address: 1 })
            .limit(this.clampLimit(query?.limit))
            .toArray();
        return docs.map((doc) => this.toTag(doc));
    }

    /** @inheritdoc */
    public async getTagsBySource(source: string): Promise<IAddressTag[]> {
        const sourceId = String(source ?? '').trim();
        if (sourceId.length === 0) {
            throw new Error('getTagsBySource requires a non-empty source id');
        }
        const collection = this.database.getCollection<IAddressTagDocument>(ADDRESS_TAGS_COLLECTION);
        // Loaded through the multikey `sources.id` index, the same query
        // `syncSource` uses for a source's holdings. A document stays under
        // the index after the source withdraws, so the source's own element
        // decides liveness here rather than the document's `active` flag,
        // which another source or a human can hold true.
        const docs = await collection.find({ 'sources.id': sourceId })
            .sort({ address: 1, tag: 1 })
            .toArray();
        return docs
            .filter((doc) => (doc.sources ?? []).some((element) => element.id === sourceId && !element.withdrawnAt))
            .map((doc) => this.toTag(doc));
    }

    /** @inheritdoc */
    public async listTags(query?: IAddressTagListQuery): Promise<string[]> {
        const limit = this.clampLimit(query?.limit);
        // The liveness filter keeps withdrawn-only tags out of the vocabulary
        // pickers feed from — a tag no source or human still asserts should
        // not be offered for autocomplete.
        const filter: Record<string, unknown> = { active: true };
        if (query?.prefix) {
            filter.tag = { $regex: `^${escapeRegex(query.prefix)}` };
        }
        const collection = this.database.getCollection<IAddressTagDocument>(ADDRESS_TAGS_COLLECTION);
        // distinct() has no limit parameter, so sort/limit in an aggregation.
        const rows = await collection.aggregate<{ _id: string }>([
            { $match: filter },
            { $group: { _id: '$tag' } },
            { $sort: { _id: 1 } },
            { $limit: limit }
        ]).toArray();
        return rows.map((row) => row._id);
    }

    /** @inheritdoc */
    public async getTagSummary(query?: IAddressTagSummaryQuery): Promise<IAddressTagSummary> {
        const limit = this.clampLimit(query?.limit);
        const collection = this.database.getCollection<IAddressTagDocument>(ADDRESS_TAGS_COLLECTION);
        // Every read here carries the liveness filter, so the summary counts
        // what the rest of the surface actually shows. Counting withdrawn
        // machine assertions would report a vocabulary an operator cannot find
        // anywhere else in the UI.
        const liveOnly = { active: true };

        // The tag grouping runs without a `$limit` stage even though the
        // caller asked for one. Truncating in the pipeline would make the
        // group count unavailable, and `totalTags` is the figure that lets the
        // UI say "showing the top 20 of 63" instead of implying it listed
        // everything. One row per distinct tag is a small result even on a
        // large collection, because the vocabulary is bounded by how many
        // labels people actually invent — unlike the address set below.
        const grouped = await collection.aggregate<{ _id: string; addresses: number }>([
            { $match: liveOnly },
            { $group: { _id: '$tag', addresses: { $sum: 1 } } },
            { $sort: { addresses: -1, _id: 1 } }
        ]).toArray();
        const tags: IAddressTagCount[] = grouped
            .slice(0, limit)
            .map((row) => ({ tag: row._id, addresses: row.addresses }));

        // Distinct addresses cannot be derived from the rows above: an address
        // carrying three tags contributes to three of them, so summing the
        // counts would report assignments and call them addresses. A second
        // grouping is the price of a correct figure. It groups the whole live
        // collection, which is why the contract documents this as a management
        // read rather than something to put on a request path.
        const addressGroups = await collection.aggregate<{ _id: string }>([
            { $match: liveOnly },
            { $group: { _id: '$address' } }
        ]).toArray();

        return {
            tags,
            totalTags: grouped.length,
            totalAddresses: addressGroups.length,
            totalAssignments: await collection.countDocuments(liveOnly)
        };
    }

    /** @inheritdoc */
    public async searchTags(query?: IAddressTagSearchQuery): Promise<IAddressTag[]> {
        const limit = this.clampLimit(query?.limit);
        const skip = Math.max(0, Math.floor(query?.skip ?? 0));
        const collection = this.database.getCollection<IAddressTagDocument>(ADDRESS_TAGS_COLLECTION);
        const docs = await collection.find(this.buildSearchFilter(query?.search) as Partial<IAddressTagDocument>)
            .sort({ address: 1, tag: 1 })
            .skip(skip)
            .limit(limit)
            .toArray();
        return docs.map((doc) => this.toTag(doc));
    }

    /** @inheritdoc */
    public async searchAddresses(query?: IAddressTagSearchQuery): Promise<IAddressTagGroup[]> {
        const limit = this.clampLimit(query?.limit);
        const skip = Math.max(0, Math.floor(query?.skip ?? 0));
        const collection = this.database.getCollection<IAddressTagDocument>(ADDRESS_TAGS_COLLECTION);
        // Two reads rather than one grouped pipeline. The pipeline pages the
        // *addresses* that match; the follow-up find loads their complete tag
        // lists. Grouping the matched documents alone would return only the
        // assignments that satisfied the search text, so an address located by
        // one of its tags would render as if that were its only tag.
        const matched = await collection.aggregate<{ _id: string }>([
            { $match: this.buildSearchFilter(query?.search) },
            { $group: { _id: '$address' } },
            { $sort: { _id: 1 } },
            { $skip: skip },
            { $limit: limit }
        ]).toArray();
        const addresses = matched.map((row) => row._id);
        if (addresses.length === 0) {
            return [];
        }
        // The tag-list load carries the liveness filter too: an address found
        // by one live tag must not render its withdrawn tags alongside it.
        const docs = await collection.find({ address: { $in: addresses }, active: true })
            .sort({ address: 1, tag: 1 })
            .toArray();
        return this.groupDocumentsByAddress(addresses, docs);
    }

    /** @inheritdoc */
    public async updateTags(renames: IAddressTagRename[], actor?: string): Promise<IAddressTag[]> {
        if (renames.length > MAX_BATCH) {
            throw new Error(`Batch exceeds ${MAX_BATCH} renames`);
        }
        const cleaned = renames.map((rename) => ({
            address: this.requireAddress(rename.address),
            oldTag: this.requireTag(rename.oldTag),
            newTag: this.requireTag(rename.newTag)
        }));
        const collection = this.database.getCollection<IAddressTagDocument>(ADDRESS_TAGS_COLLECTION);
        const now = new Date();
        const changes: IAddressTagRenameLogEntry[] = [];
        for (const rename of cleaned) {
            if (rename.oldTag === rename.newTag) {
                changes.push({ ...rename, outcome: 'skipped-same' });
                continue;
            }
            const source = await collection.findOne({ address: rename.address, tag: rename.oldTag });
            if (!source) {
                // Missing pair — the instruction is skipped by contract.
                changes.push({ ...rename, outcome: 'skipped-missing' });
                continue;
            }
            const target = await collection.findOne({ address: rename.address, tag: rename.newTag });
            const carriesSources = (source.sources ?? []).length > 0;
            if (target || carriesSources) {
                // The human claim moves onto the destination pair, upserted
                // when it does not exist yet. The old document cannot simply
                // be renamed or deleted when it carries source elements: a
                // source asserted the *old* tag text, so renaming would
                // relabel provenance the source never asserted, and deleting
                // (the old collapse behaviour) would silently destroy it.
                // Instead the destination gains `manual`, and the old document
                // gets the clear-and-recompute treatment below. The claim
                // brings its expiry along, or a temporary tag would become
                // permanent by being renamed. A human claim already on the
                // destination keeps its own terms instead.
                const destinationClaimed = target !== null && target.manual !== false;
                const movedExpiry = destinationClaimed ? undefined : source.manualExpiry;
                await collection.updateOne(
                    { address: rename.address, tag: rename.newTag },
                    {
                        $set: { manual: true, active: true, updatedAt: now, ...(movedExpiry ? { manualExpiry: movedExpiry } : {}) },
                        $setOnInsert: { address: rename.address, tag: rename.newTag, createdAt: now, sources: [] }
                    },
                    { upsert: true }
                );
                const released = await this.releaseManualClaim(source, now);
                changes.push({
                    ...rename,
                    outcome: 'claim-moved',
                    createdAt: target?.createdAt ?? now,
                    destinationExisted: Boolean(target),
                    destinationSources: target?.sources ?? [],
                    oldDocument: released.deleted ? 'deleted' : 'kept',
                    oldDocumentActive: released.active,
                    oldDocumentSources: source.sources ?? []
                });
                await this.recordChange(
                    rename.address,
                    { kind: 'renamed', tag: rename.newTag, previousTag: rename.oldTag, claim: MANUAL_CLAIM, stillLive: released.active },
                    this.humanAuthor(actor),
                    now
                );
                continue;
            }
            // Plain rename: no collision and nothing but the human claim on
            // the document, so it moves in place, keeping its createdAt. The
            // claim flags are restated so a pre-migration document leaves this
            // write fully stamped like any other.
            await collection.updateOne(
                { address: rename.address, tag: rename.oldTag },
                { $set: { tag: rename.newTag, manual: true, active: true, updatedAt: now } }
            );
            changes.push({ ...rename, outcome: 'renamed', createdAt: source.createdAt });
            await this.recordChange(
                rename.address,
                { kind: 'renamed', tag: rename.newTag, previousTag: rename.oldTag, claim: MANUAL_CLAIM, stillLive: false },
                this.humanAuthor(actor),
                now
            );
        }
        this.logger.info({ actor: actor ?? UNATTRIBUTED_ACTOR, requested: cleaned.length, changes }, 'Address tags renamed');
        return this.findPairs(cleaned.map((rename) => ({ address: rename.address, tag: rename.newTag })));
    }

    /** @inheritdoc */
    public async deleteTags(tags: IAddressTagPair[], actor?: string): Promise<number> {
        const pairs = this.normalizePairs(tags);
        let deleted = 0;
        if (pairs.length > 0) {
            const outcome = await this.clearHumanClaims(pairs, actor);
            deleted = outcome.deleted;
            this.logger.info({ actor: actor ?? UNATTRIBUTED_ACTOR, requested: pairs.length, deleted, changes: outcome.changes }, 'Address tags deleted');
        }
        return deleted;
    }

    /** @inheritdoc */
    public async deleteTagsByTag(tags: string[], actor?: string): Promise<IAddressTagDeleteByTagResult> {
        // The human write path, so the reserved prefixes are refused here
        // exactly as a pair-wise delete refuses them: retiring `ofac:sdn`
        // everywhere is a source's decision, not an operator's.
        if (tags.length > MAX_BATCH) {
            throw new Error(`Batch exceeds ${MAX_BATCH} tags`);
        }
        const cleaned = [...new Set(tags.map((tag) => this.requireTag(tag)))];
        const result: IAddressTagDeleteByTagResult = { tags: cleaned, matched: 0, deleted: 0, retained: 0, addresses: [] };
        if (cleaned.length > 0) {
            const collection = this.database.getCollection<IAddressTagDocument>(ADDRESS_TAGS_COLLECTION);
            // Only live pairs are candidates. A document that is already
            // inactive has no human claim left to clear, and listing it would
            // overstate what the call matched.
            const docs = await collection.find({ tag: { $in: cleaned }, active: true })
                .sort({ tag: 1, address: 1 })
                .toArray();
            const pairs = docs.map((doc) => ({ address: doc.address, tag: doc.tag }));
            const outcome = await this.clearHumanClaims(pairs, actor, docs);
            result.matched = pairs.length;
            result.deleted = outcome.deleted;
            result.retained = outcome.retained;
            result.addresses = [...new Set(pairs.map((pair) => pair.address))].sort();
            this.logger.info(
                { actor: actor ?? UNATTRIBUTED_ACTOR, tags: cleaned, matched: result.matched, deleted: result.deleted, retained: result.retained, changes: outcome.changes },
                'Address tags deleted everywhere'
            );
        }
        return result;
    }

    /**
     * Remove the human claim from each pair, which is the one operation both
     * delete paths share. Kept in one place so a pair-wise delete and a
     * tag-wide delete cannot drift in how they treat a document a machine
     * source also asserts.
     *
     * A document with no source elements carries nothing but the human claim,
     * so it is removed. A document that also carries machine assertions keeps
     * them, because an admin removing their own tag does not revoke an
     * external source's: the human claim is cleared, liveness is recomputed,
     * and the document stays for the sources' audit trail. A pair is counted
     * as taken effect on only when a human claim was actually removed or
     * cleared, since deleting a pair only a machine asserts changes nothing
     * the caller can observe. A pair whose document is still live after the
     * write is also counted as retained, because the tag has not disappeared
     * from that address even when the human claim on it is gone.
     *
     * @param pairs - Validated, deduplicated pairs to act on.
     * @param actor - Who asked for the delete, named in each ledger entry.
     * @param known - Documents already loaded for those pairs, when the caller
     *                resolved the pairs from a query of its own. The tag-wide
     *                delete supplies them so this method does not read back a
     *                set it has just read; the pair-wise delete leaves it out,
     *                because its pairs come from the caller and are capped by
     *                `MAX_BATCH`.
     * @returns How many pairs the call took effect on, how many still carry
     *          the tag through a machine source, and one log entry per pair
     *          naming its outcome.
     */
    private async clearHumanClaims(
        pairs: IAddressTagPair[],
        actor: string | undefined,
        known?: IAddressTagDocument[]
    ): Promise<{ deleted: number; retained: number; changes: IAddressTagDeleteLogEntry[] }> {
        const collection = this.database.getCollection<IAddressTagDocument>(ADDRESS_TAGS_COLLECTION);
        const now = new Date();
        // One read for the whole set rather than one per pair. A tag-wide
        // delete is not capped by `MAX_BATCH`, so reading per pair would cost
        // a round trip for every address carrying the tag.
        const documents = known ?? await this.findPairDocuments(pairs);
        const stored = new Map(documents.map((doc) => [this.pairKey(doc.address, doc.tag), doc]));
        const changes: IAddressTagDeleteLogEntry[] = new Array<IAddressTagDeleteLogEntry>(pairs.length);
        let deleted = 0;
        let retained = 0;
        // Each pair still gets its own write, because its log entry records
        // whether that write took effect, but a chunk of them is in flight at
        // once, so the call's duration grows with the number of chunks rather
        // than the number of pairs. Entries are written by index so the log
        // keeps the order of `pairs` however the writes complete.
        for (let start = 0; start < pairs.length; start += DELETE_WRITE_CONCURRENCY) {
            const chunk = pairs.slice(start, start + DELETE_WRITE_CONCURRENCY);
            await Promise.all(chunk.map(async (pair, offset) => {
                const index = start + offset;
                const doc = stored.get(this.pairKey(pair.address, pair.tag));
                if (!doc) {
                    changes[index] = { ...pair, outcome: 'not-found' };
                    return;
                }
                const sources = doc.sources ?? [];
                if (sources.length === 0) {
                    const result = await collection.deleteOne({ address: pair.address, tag: pair.tag });
                    const removed = result.deletedCount ?? 0;
                    deleted += removed;
                    // A zero count means another request removed the pair
                    // between the read and the delete, so this call changed
                    // nothing and the log says so.
                    changes[index] = removed > 0
                        ? { ...pair, outcome: 'deleted', createdAt: doc.createdAt, active: false, sources }
                        : { ...pair, outcome: 'not-found' };
                    if (removed > 0) {
                        await this.recordChange(
                            pair.address,
                            { kind: 'removed', tag: pair.tag, claim: MANUAL_CLAIM, stillLive: false },
                            this.humanAuthor(actor),
                            now
                        );
                    }
                    return;
                }
                const active = this.computeActive(false, sources);
                await collection.updateOne(
                    { address: pair.address, tag: pair.tag },
                    { $set: { manual: false, active, updatedAt: now }, $unset: { manualExpiry: '' } }
                );
                if (doc.manual === true) {
                    deleted += 1;
                    await this.recordChange(
                        pair.address,
                        { kind: 'removed', tag: pair.tag, claim: MANUAL_CLAIM, stillLive: active },
                        this.humanAuthor(actor),
                        now
                    );
                }
                if (active) {
                    retained += 1;
                }
                changes[index] = {
                    ...pair,
                    outcome: doc.manual === true ? 'claim-cleared' : 'no-human-claim',
                    createdAt: doc.createdAt,
                    active,
                    sources
                };
            }));
        }
        return { deleted, retained, changes };
    }

    /** @inheritdoc */
    public async syncSource(
        source: string,
        assertions: IAddressTagAssertion[],
        mode: 'snapshot' | 'delta',
        withdrawn?: IAddressTagAssertion[]
    ): Promise<IAddressTagSyncResult> {
        const sourceId = String(source ?? '').trim();
        if (sourceId.length === 0) {
            throw new Error('syncSource requires a non-empty source id');
        }
        const result: IAddressTagSyncResult = { source: sourceId, added: 0, refreshed: 0, withdrawn: 0, rejected: 0, expired: 0 };
        const collection = this.database.getCollection<IAddressTagDocument>(ADDRESS_TAGS_COLLECTION);
        const now = new Date();

        // Validate the whole batch up front, skipping (not failing on) bad
        // entries: one malformed feed row must not block the rest of a
        // sanctions update. Validation happens before the snapshot floor so
        // the floor compares counts of assertions that could actually apply.
        const valid = this.validateAssertions(assertions, sourceId, result, now);

        // This source's current live holdings, loaded through the multikey
        // `sources.id` index. Both the snapshot diff and the delta withdrawal
        // path need the stored documents to recompute `active` afterwards.
        const holdings = await collection.find({ 'sources.id': sourceId }).toArray();
        const heldByKey = new Map<string, IAddressTagDocument>();
        const liveKeys = new Set<string>();
        for (const doc of holdings) {
            const key = this.pairKey(doc.address, doc.tag);
            heldByKey.set(key, doc);
            const element = (doc.sources ?? []).find((item) => item.id === sourceId);
            if (element && !element.withdrawnAt) {
                liveKeys.add(key);
            }
        }

        // Snapshot floor: an empty or truncated download must never be read
        // as "everything was delisted". Half the current holdings is crude,
        // but mass-withdrawal of sanctions data is the worst failure mode
        // available, so refusing loudly beats reconciling quietly.
        if (mode === 'snapshot' && liveKeys.size > 0 && valid.length < liveKeys.size / 2) {
            throw new Error(
                `Refusing snapshot reconcile for source '${sourceId}': fetched ${valid.length} assertions `
                + `against ${liveKeys.size} currently held — a truncated feed must not mass-withdraw`
            );
        }

        const assertedKeys = new Set<string>();
        // The observation time this pass has already written for each pair.
        // Holdings are read once before the loop, so a batch that repeats a
        // pair would otherwise resolve every one of its assertions against the
        // pre-batch element, letting an older assertion overwrite the date a
        // newer one just wrote and expire the tag early. Resolving against
        // what the batch last wrote keeps the date moving one way only.
        const appliedByKey = new Map<string, Date>();
        // Which pairs this source holds live as the pass goes on. A feed
        // repeats its whole list on every run, so only a pair that was not
        // live a moment ago is recorded as added; a refresh is not a change.
        const currentlyLive = new Set(liveKeys);
        for (const assertion of valid) {
            const key = this.pairKey(assertion.address, assertion.tag);
            // Counted as asserted whatever happens below, so a snapshot does
            // not withdraw an expired pair a second time.
            assertedKeys.add(key);
            const held = heldByKey.get(key);
            const applied = appliedByKey.get(key);
            const observedAt = this.resolveObservedAt(
                applied
                    ? { id: sourceId, observedAt: applied }
                    : (liveKeys.has(key) ? this.findSourceElement(held, sourceId) : undefined),
                assertion,
                now
            );
            appliedByKey.set(key, observedAt);
            if (assertion.expiresAfterDays !== undefined && hasExpired(observedAt, assertion.expiresAfterDays, now)) {
                result.expired += 1;
                if (held && currentlyLive.has(key) && await this.withdrawSourceElement(held, sourceId, now, 'expired', observedAt)) {
                    currentlyLive.delete(key);
                    this.logExpired(held.address, held.tag, sourceId, observedAt, assertion.expiresAfterDays);
                    result.withdrawn += 1;
                }
            } else {
                const refreshed = await this.applyAssertion(assertion, sourceId, observedAt, now);
                if (!currentlyLive.has(key)) {
                    currentlyLive.add(key);
                    await this.recordChange(
                        assertion.address,
                        {
                            kind: 'added',
                            tag: assertion.tag,
                            claim: sourceId,
                            expiry: assertion.expiresAfterDays === undefined ? null : { observedAt, expiresAfterDays: assertion.expiresAfterDays }
                        },
                        { kind: 'system', id: sourceId },
                        now
                    );
                }
                if (refreshed) {
                    result.refreshed += 1;
                } else {
                    result.added += 1;
                }
            }
        }

        // Withdrawal set: in snapshot mode it is the diff against what the
        // source just asserted; in delta mode it is exactly the revocations
        // the caller passed, restricted to pairs this source actually holds
        // live (revoking something never held, or already withdrawn, is a
        // no-op rather than an error, which is what makes replays after a
        // cursor overlap safe).
        let keysToWithdraw: string[];
        if (mode === 'snapshot') {
            keysToWithdraw = [...liveKeys].filter((key) => !assertedKeys.has(key));
        } else {
            const revocations = this.validateAssertions(withdrawn ?? [], sourceId, result, now);
            // Deduplicated, because a revocation repeated in one batch is one
            // withdrawal and must be counted and recorded once.
            keysToWithdraw = [...new Set(revocations.map((item) => this.pairKey(item.address, item.tag)))]
                .filter((key) => liveKeys.has(key) && currentlyLive.has(key));
        }
        for (const key of keysToWithdraw) {
            const doc = heldByKey.get(key);
            if (!doc) {
                continue;
            }
            if (await this.withdrawSourceElement(doc, sourceId, now, 'removed')) {
                result.withdrawn += 1;
            }
        }

        this.logger.info(result, 'Source reconcile applied');
        return result;
    }

    /**
     * Withdraw every live source element whose `observedAt` is older than
     * its own `expiresAfterDays` allows. A source that sets an expiry stops
     * re-asserting a tag once it has no new evidence, so without this sweep
     * the tag would stay live for good with nothing confirming it.
     *
     * Only elements that carry an expiry are read, through the sparse index
     * on `sources.expiresAfterDays`. Withdrawal is the same soft withdrawal a
     * source's own revocation uses, so the element stays for audit, a human
     * claim or another source keeps the tag live, and fresh evidence later
     * brings it back. Each withdrawn tag is logged as its own info entry.
     * Not on `IAddressTagService`: only the module's scheduled job runs it.
     *
     * @param now - The time to judge expiry against; injectable for tests.
     * @returns How many source elements were withdrawn.
     */
    public async expireSources(now: Date = new Date()): Promise<number> {
        const collection = this.database.getCollection<IAddressTagDocument>(ADDRESS_TAGS_COLLECTION);
        const candidates = await collection
            .find({ 'sources.expiresAfterDays': { $exists: true }, active: true })
            .toArray();
        let expired = 0;
        for (const candidate of candidates) {
            for (const element of candidate.sources ?? []) {
                if (
                    element.expiresAfterDays !== undefined &&
                    !element.withdrawnAt &&
                    hasExpired(element.observedAt, element.expiresAfterDays, now)
                ) {
                    // The observation judged here goes into the withdrawal, so
                    // a reconcile that refreshed this element since the read
                    // above keeps its evidence. Liveness comes from stored
                    // state, which also settles a document whose second
                    // source expires in the same run.
                    if (await this.withdrawSourceElement(candidate, element.id, now, 'expired', new Date(element.observedAt))) {
                        this.logExpired(candidate.address, candidate.tag, element.id, element.observedAt, element.expiresAfterDays);
                        expired += 1;
                    }
                }
            }
        }
        return expired;
    }

    /**
     * Withdraw every human claim whose expiry has passed, so a tag added by
     * hand for something that can quietly stop being true does not outlive
     * its evidence. The same hourly job runs this beside `expireSources`.
     *
     * Only documents whose human claim carries an expiry are read, through
     * their own sparse index. Each withdrawn claim is logged the way an
     * expired machine claim is, naming `manual` as its source.
     * Not on `IAddressTagService`: only the module's scheduled job runs it.
     *
     * @param now - The time to judge expiry against; injectable for tests.
     * @returns How many human claims were withdrawn.
     */
    public async expireManualClaims(now: Date = new Date()): Promise<number> {
        const collection = this.database.getCollection<IAddressTagDocument>(ADDRESS_TAGS_COLLECTION);
        const candidates = await collection
            .find({ 'manualExpiry.expiresAfterDays': { $exists: true } })
            .toArray();
        let expired = 0;
        for (const candidate of candidates) {
            const expiry = candidate.manualExpiry;
            if (
                expiry &&
                hasExpired(expiry.observedAt, expiry.expiresAfterDays, now) &&
                await this.withdrawExpiredManualClaim(candidate, expiry, now)
            ) {
                this.logExpired(candidate.address, candidate.tag, MANUAL_CLAIM, expiry.observedAt, expiry.expiresAfterDays);
                expired += 1;
            }
        }
        return expired;
    }

    /**
     * Remove one expired human claim, with the same result as an admin
     * deleting it: a document that holds nothing else is removed, and one a
     * machine source has asserted stays for the source. The withdrawal is
     * recorded in the address's ledger, which is then the only place the tag
     * can still be read once its document is gone.
     *
     * Every write is conditional on the expiry the sweep judged, because an
     * admin can renew or lift it between the read and the write, and that
     * newer decision must stand.
     *
     * @param doc - The document as the sweep read it, used only to address it.
     * @param expiry - The expiry that was judged to have passed.
     * @param now - The sweep's single timestamp.
     * @returns True when this call removed the claim, so only real
     *   withdrawals are counted and logged.
     */
    private async withdrawExpiredManualClaim(doc: IAddressTagDocument, expiry: IAddressTagManualExpiry, now: Date): Promise<boolean> {
        const collection = this.database.getCollection<IAddressTagDocument>(ADDRESS_TAGS_COLLECTION);
        const judged = {
            address: doc.address,
            tag: doc.tag,
            'manualExpiry.observedAt': { $lte: new Date(expiry.observedAt) },
            'manualExpiry.expiresAfterDays': expiry.expiresAfterDays
        };
        const removed = await collection.deleteOne({ ...judged, sources: { $size: 0 } });
        let withdrawn = (removed.deletedCount ?? 0) > 0;
        let stillLive = false;
        if (!withdrawn) {
            const cleared = await collection.updateOne(judged, { $set: { manual: false, updatedAt: now }, $unset: { manualExpiry: '' } });
            withdrawn = cleared.matchedCount > 0;
            if (withdrawn) {
                // Liveness comes from the document as it stands now, and the
                // `manual: false` test leaves alone a claim added since.
                const stored = (await collection.findOne({ address: doc.address, tag: doc.tag })) ?? doc;
                stillLive = this.computeActive(false, stored.sources ?? []);
                await collection.updateOne(
                    { address: doc.address, tag: doc.tag, manual: false },
                    { $set: { active: stillLive } }
                );
            }
        }
        if (withdrawn) {
            await this.recordChange(
                doc.address,
                { kind: 'expired', tag: doc.tag, claim: MANUAL_CLAIM, stillLive, expiry },
                { kind: 'system', id: EXPIRY_AUTHOR_ID },
                now
            );
        }
        return withdrawn;
    }

    /** @inheritdoc */
    public async syncDefinitions(source: string, definitions: IAddressTagDefinition[]): Promise<IAddressTagDefinitionSyncResult> {
        const sourceId = String(source ?? '').trim();
        if (sourceId.length === 0) {
            throw new Error('syncDefinitions requires a non-empty source id');
        }
        if (definitions.length > MAX_BATCH) {
            throw new Error(`Batch exceeds ${MAX_BATCH} definitions`);
        }
        const result: IAddressTagDefinitionSyncResult = { source: sourceId, defined: 0, removed: 0, rejected: 0 };
        const valid = this.validateDefinitions(definitions, sourceId, result);
        result.removed = await this.definitions.replace(sourceId, valid, new Date());
        result.defined = valid.length;
        this.logger.info(result, 'Tag definitions synced');
        return result;
    }

    /** @inheritdoc */
    public async getTagDefinitions(tags: string[]): Promise<IAddressTagSourceDefinition[]> {
        return this.definitions.findByTags(this.normalizeTagValues(tags));
    }

    /**
     * Validate one source's definitions, counting failures into the running
     * result instead of throwing, as `validateAssertions` does for tags.
     *
     * The tag goes through `requireTag` with the reserved prefixes allowed,
     * because a definition explains a tag only a machine source can write.
     * A second definition of a tag already in the batch is refused rather
     * than overwriting the first, so the stored meaning never depends on the
     * order a source happened to send them in.
     *
     * @param definitions - Raw definitions from the source.
     * @param sourceId - The source being synced, for the rejection log line.
     * @param result - Running counts; `rejected` is incremented in place.
     * @returns The definitions that passed, trimmed, one per tag.
     */
    private validateDefinitions(
        definitions: IAddressTagDefinition[],
        sourceId: string,
        result: IAddressTagDefinitionSyncResult
    ): IAddressTagDefinition[] {
        const byTag = new Map<string, IAddressTagDefinition>();
        for (const definition of definitions) {
            try {
                const tag = this.requireTag(definition.tag, { allowReserved: true });
                const meaning = String(definition.meaning ?? '').trim();
                if (meaning.length === 0 || meaning.length > MAX_MEANING_LENGTH) {
                    throw new Error(`Invalid meaning: must be 1-${MAX_MEANING_LENGTH} characters`);
                }
                if (byTag.has(tag)) {
                    throw new Error(`Duplicate definition of '${tag}' in one batch`);
                }
                byTag.set(tag, { tag, meaning });
            } catch (error) {
                result.rejected += 1;
                this.logger.warn(
                    { source: sourceId, tag: definition.tag, error: error instanceof Error ? error.message : String(error) },
                    'Rejected tag definition'
                );
            }
        }
        return [...byTag.values()];
    }

    /**
     * Validate one batch of source assertions, counting failures into the
     * running result instead of throwing. Machine feeds are external input:
     * a single malformed address in an 80MB export must cost one logged
     * rejection, not the whole reconcile.
     *
     * @param assertions - Raw assertions from a source's fetcher.
     * @param sourceId - The source being reconciled, for the rejection log line.
     * @param result - Running counts; `rejected` is incremented in place.
     * @param now - The reconcile pass's single timestamp, which bounds how far
     *   into the future an `observedAt` may be.
     * @returns The assertions that passed validation, normalized.
     */
    private validateAssertions(
        assertions: IAddressTagAssertion[],
        sourceId: string,
        result: IAddressTagSyncResult,
        now: Date
    ): IAddressTagAssertion[] {
        const valid: IAddressTagAssertion[] = [];
        for (const assertion of assertions) {
            try {
                const checked: IAddressTagAssertion = {
                    address: this.requireAddress(assertion.address),
                    // The ingestion path is the one writer allowed to use the
                    // reserved prefixes — that is what they are reserved for.
                    tag: this.requireTag(assertion.tag, { allowReserved: true }),
                    ref: assertion.ref,
                    url: assertion.url
                };
                if (assertion.observedAt !== undefined) {
                    checked.observedAt = requireObservedAt(assertion.observedAt, now);
                }
                if (assertion.expiresAfterDays !== undefined) {
                    checked.expiresAfterDays = requireExpiryDays(assertion.expiresAfterDays);
                }
                valid.push(checked);
            } catch (error) {
                result.rejected += 1;
                this.logger.warn(
                    { source: sourceId, assertion, error: error instanceof Error ? error.message : String(error) },
                    'Rejected source assertion'
                );
            }
        }
        return valid;
    }

    /**
     * Apply one validated assertion for one source, in the two-step shape
     * MongoDB requires because it has no single "upsert an array element"
     * operator.
     *
     * Step 1 refreshes this source's element when it is already on the
     * document. The `sources.id` test lives in the *filter*, not only in
     * `arrayFilters`, so `matchedCount` answers exactly one question: was this
     * source already on the document? Branching on `modifiedCount` instead
     * would misreport, because the top-level `updatedAt`/`active` writes apply
     * to any matched document, making `modifiedCount` 1 whether or not the
     * element existed — step 2 would then never run and a second source's
     * element would never be pushed. Clearing `withdrawnAt` in step 1 is what
     * makes a re-listing work: an address the source removes and later
     * restores comes back live instead of staying invisible.
     *
     * Step 2 runs when the source is new to the document (or the document is
     * new) and pushes the element, creating the document as machine-only
     * (`manual: false`) when it did not exist.
     *
     * The element's expiry follows the assertion exactly: set when the
     * assertion carries one, cleared when it does not, because every
     * assertion states the source's current setting.
     *
     * @param assertion - The validated assertion to apply.
     * @param sourceId - The source whose element is written.
     * @param observedAt - The element's observation time, already resolved
     *   by `resolveObservedAt` so it never moves backwards.
     * @param now - The reconcile pass's single timestamp.
     * @returns True when step 1 refreshed an existing element, false when
     *          step 2 added one, so the caller can count added vs refreshed.
     */
    private async applyAssertion(
        assertion: IAddressTagAssertion,
        sourceId: string,
        observedAt: Date,
        now: Date
    ): Promise<boolean> {
        const collection = this.database.getCollection<IAddressTagDocument>(ADDRESS_TAGS_COLLECTION);
        const refresh: Record<string, unknown> = {
            'sources.$[elem].observedAt': observedAt,
            updatedAt: now,
            active: true
        };
        const clear: Record<string, ''> = { 'sources.$[elem].withdrawnAt': '' };
        if (assertion.ref !== undefined) {
            refresh['sources.$[elem].ref'] = assertion.ref;
        }
        if (assertion.url !== undefined) {
            refresh['sources.$[elem].url'] = assertion.url;
        }
        if (assertion.expiresAfterDays !== undefined) {
            refresh['sources.$[elem].expiresAfterDays'] = assertion.expiresAfterDays;
        } else {
            clear['sources.$[elem].expiresAfterDays'] = '';
        }
        const touched = await collection.updateOne(
            { address: assertion.address, tag: assertion.tag, 'sources.id': sourceId },
            {
                $set: refresh,
                $unset: clear
            },
            { arrayFilters: [{ 'elem.id': sourceId }] }
        );
        if (touched.matchedCount > 0) {
            return true;
        }
        const element: IAddressTagSource = { id: sourceId, observedAt };
        if (assertion.ref !== undefined) {
            element.ref = assertion.ref;
        }
        if (assertion.url !== undefined) {
            element.url = assertion.url;
        }
        if (assertion.expiresAfterDays !== undefined) {
            element.expiresAfterDays = assertion.expiresAfterDays;
        }
        await collection.updateOne(
            { address: assertion.address, tag: assertion.tag },
            {
                $push: { sources: element },
                $setOnInsert: { manual: false, createdAt: now },
                $set: { updatedAt: now, active: true }
            },
            { upsert: true }
        );
        return false;
    }

    /**
     * Soft-withdraw one source's element on one document: stamp
     * `withdrawnAt` on that element alone and bring the document's liveness
     * back in line. The document is never deleted — the element stays as the
     * audit record of what the source asserted and when it stopped.
     *
     * The stamp is conditional on stored state rather than on the copy the
     * caller loaded, because the expiry sweep and a source's own reconcile
     * are separate scheduler jobs and the scheduler only stops a job
     * overlapping itself. `observedNoLaterThan` carries the observation the
     * caller judged, so an element a reconcile has refreshed since that read
     * keeps its freshly confirmed evidence. Liveness is then derived from the
     * document as it stands after the stamp, not from the caller's copy: a
     * human claim or another source's element that arrived in between must
     * keep the tag live, since every read surface filters on `active` and a
     * wrong `false` hides the tag until the next write to the document.
     *
     * @param doc - The stored document as loaded by the caller, used only to address it.
     * @param sourceId - The source whose element is being withdrawn.
     * @param now - The reconcile pass's single timestamp.
     * @param kind - Whether the source withdrew the tag or its expiry passed,
     *   which the ledger entry states.
     * @param observedNoLaterThan - The observation time that justified the
     *   withdrawal, when the decision rested on one. A source revoking its
     *   own claim omits it, because that holds however fresh the evidence is.
     * @returns True when this call withdrew the element, false when stored
     *   state no longer allowed it, so callers count and log only real withdrawals.
     */
    private async withdrawSourceElement(
        doc: IAddressTagDocument,
        sourceId: string,
        now: Date,
        kind: 'removed' | 'expired',
        observedNoLaterThan?: Date
    ): Promise<boolean> {
        const collection = this.database.getCollection<IAddressTagDocument>(ADDRESS_TAGS_COLLECTION);
        const element: Record<string, unknown> = { 'elem.id': sourceId, 'elem.withdrawnAt': { $exists: false } };
        if (observedNoLaterThan !== undefined) {
            element['elem.observedAt'] = { $lte: observedNoLaterThan };
        }
        await collection.updateOne(
            { address: doc.address, tag: doc.tag, 'sources.id': sourceId },
            { $set: { 'sources.$[elem].withdrawnAt': now, updatedAt: now } },
            { arrayFilters: [element] }
        );
        const stored = (await collection.findOne({ address: doc.address, tag: doc.tag })) ?? doc;
        const stillLive = this.computeActive(stored.manual === true, stored.sources ?? []);
        await collection.updateOne(
            { address: doc.address, tag: doc.tag },
            { $set: { active: stillLive, updatedAt: now } }
        );
        const mine = (stored.sources ?? []).find((item) => item.id === sourceId);
        const withdrawn = mine?.withdrawnAt !== undefined && new Date(mine.withdrawnAt).getTime() === now.getTime();
        if (withdrawn) {
            await this.recordChange(
                doc.address,
                { kind, tag: doc.tag, claim: sourceId, stillLive },
                { kind: 'system', id: kind === 'expired' ? EXPIRY_AUTHOR_ID : sourceId },
                now
            );
        }
        return withdrawn;
    }

    /**
     * Record one tag change in the address's ledger, straight after the write
     * it describes. Recording per write rather than per batch means a batch
     * that fails partway still leaves an entry for every tag it changed.
     *
     * A failure here is logged and not thrown. The tag has already changed, so
     * throwing would report a completed change as failed and would stop a
     * sanctions reconcile over its history. The error entry carries the whole
     * change, so an admin can add the missing record by hand.
     *
     * @param address - The address whose tag changed.
     * @param change - What happened to the tag.
     * @param author - The admin, machine source, or job that changed it.
     * @param at - The time the write was stamped with.
     */
    private async recordChange(address: string, change: IAddressTagRecordedChange, author: IAddressTagJudgementAuthor, at: Date): Promise<void> {
        try {
            await this.changeRecorder.recordChange(address, change, author, at);
        } catch (error) {
            this.logger.error({ error, address, change, author, at }, 'Address tag changed but the change was not recorded in its ledger');
        }
    }

    /** Name the admin behind a human write, falling back to the same word the log lines use when the caller named no one. */
    private humanAuthor(actor: string | undefined): IAddressTagJudgementAuthor {
        return { kind: 'admin', id: actor ?? UNATTRIBUTED_ACTOR };
    }

    /**
     * Remove the human claim from a document during a rename, keeping or
     * deleting the document by whether machine sources still cite it. This is
     * the "clear and recompute" half of the rename correction: the human's
     * claim moved to the destination tag, but any source elements assert the
     * *old* tag text and must survive under it.
     *
     * @param doc - The old-tag document as loaded by the rename loop.
     * @param now - The mutation batch's single timestamp.
     * @returns Whether the old document was deleted and its liveness
     *          afterwards, so the rename log line can record what became of
     *          the old tag text.
     */
    private async releaseManualClaim(doc: IAddressTagDocument, now: Date): Promise<{ deleted: boolean; active: boolean }> {
        const collection = this.database.getCollection<IAddressTagDocument>(ADDRESS_TAGS_COLLECTION);
        const sources = doc.sources ?? [];
        const deleted = sources.length === 0;
        const active = this.computeActive(false, sources);
        if (deleted) {
            await collection.deleteOne({ address: doc.address, tag: doc.tag });
        } else {
            await collection.updateOne(
                { address: doc.address, tag: doc.tag },
                { $set: { manual: false, active, updatedAt: now }, $unset: { manualExpiry: '' } }
            );
        }
        return { deleted, active };
    }

    /**
     * Build the log entry for one pair in a create batch from the document
     * that existed before the upsert. Kept out of the `createTags` loop so the
     * three outcomes are decided in one readable place.
     *
     * A document with no `manual` field predates the provenance migration and
     * was typed by an admin, so it counts as already claimed, matching how
     * `toTag` reads it.
     *
     * @param pair - The normalized pair the create wrote.
     * @param existing - The stored document before the upsert, or undefined
     *                   when the pair was new.
     * @param now - The batch timestamp, which becomes `createdAt` for a new pair.
     * @param expiry - The expiry the create wrote, null when it removed one,
     *                 or undefined when it left the expiry alone.
     * @returns The entry describing what the create did to this pair.
     */
    private describeCreate(
        pair: IAddressTagPair,
        existing: IAddressTagDocument | undefined,
        now: Date,
        expiry: IAddressTagManualExpiry | null | undefined
    ): IAddressTagCreateLogEntry {
        let outcome: IAddressTagCreateLogEntry['outcome'] = 'created';
        let previous: IAddressTagCreateLogEntry['previous'] = null;
        const manualExpiry = (expiry === undefined ? existing?.manualExpiry : expiry) ?? null;
        if (existing) {
            const expiryChanged = manualExpiry?.expiresAfterDays !== existing.manualExpiry?.expiresAfterDays
                || manualExpiry?.observedAt.getTime() !== existing.manualExpiry?.observedAt.getTime();
            if (existing.manual === false) {
                outcome = 'claimed';
            } else {
                outcome = expiryChanged ? 'expiry-changed' : 'unchanged';
            }
            previous = { manual: existing.manual ?? true, active: existing.active ?? true };
        }
        return {
            address: pair.address,
            tag: pair.tag,
            outcome,
            previous,
            manual: true,
            active: true,
            manualExpiry,
            createdAt: existing?.createdAt ?? now,
            sources: existing?.sources ?? []
        };
    }

    /**
     * The liveness derivation rule, kept in one place rather than in each
     * write path: a document is active, and so visible on read surfaces, while
     * a human asserts it or any source element has not been withdrawn.
     */
    private computeActive(manual: boolean, sources: IAddressTagSource[]): boolean {
        return manual || sources.some((element) => !element.withdrawnAt);
    }

    /**
     * Stable key for a `(address, tag)` pair in the reconcile's in-memory
     * sets. The address is fixed-width base58 with no spaces, so the space
     * separator cannot be ambiguous even though tags may contain spaces.
     */
    private pairKey(address: string, tag: string): string {
        return `${address} ${tag}`;
    }

    /**
     * Validate and normalize a batch of pairs, deduplicating repeats so bulk
     * upserts never race themselves on the unique index.
     *
     * @param tags - Caller-supplied pairs.
     * @returns Trimmed, validated, deduplicated pairs.
     */
    private normalizePairs(tags: IAddressTagPair[]): IAddressTagPair[] {
        if (tags.length > MAX_BATCH) {
            throw new Error(`Batch exceeds ${MAX_BATCH} pairs`);
        }
        const seen = new Set<string>();
        const result: IAddressTagPair[] = [];
        for (const pair of tags) {
            const address = this.requireAddress(pair.address);
            const tag = this.requireTag(pair.tag);
            const key = `${address} ${tag}`;
            if (!seen.has(key)) {
                seen.add(key);
                result.push({ address, tag });
            }
        }
        return result;
    }

    /**
     * Read the expiry each input of a create batch asks for, before anything
     * is written, so a bad one refuses the whole batch like a bad tag does.
     *
     * @param tags - Caller-supplied inputs, whose pairs `normalizePairs` has
     *               already accepted.
     * @param now - The batch timestamp, the default evidence date.
     * @returns The requested expiry by `pairKey`: null to remove one,
     *          undefined to leave it alone. The first of a repeated pair wins,
     *          as it does in `normalizePairs`.
     */
    private normalizeExpiries(tags: IAddressTagCreateInput[], now: Date): Map<string, IAddressTagManualExpiry | null | undefined> {
        const byKey = new Map<string, IAddressTagManualExpiry | null | undefined>();
        for (const input of tags) {
            const key = this.pairKey(this.requireAddress(input.address), this.requireTag(input.tag));
            const expiry = requireManualExpiry(input, now);
            if (!byKey.has(key)) {
                byKey.set(key, expiry);
            }
        }
        return byKey;
    }

    /**
     * The expiry a create leaves on the human claim. A claim that already has
     * an expiry keeps the newer of the two evidence dates, the same rule
     * `resolveObservedAt` applies to a machine source, so approving an old
     * proposal cannot shorten a tag somebody has since confirmed.
     *
     * @param existing - The stored document, when the pair exists.
     * @param requested - What the caller asked for.
     * @returns The expiry to write, null to remove it, or undefined to leave it alone.
     */
    private resolveManualExpiry(
        existing: IAddressTagDocument | undefined,
        requested: IAddressTagManualExpiry | null | undefined
    ): IAddressTagManualExpiry | null | undefined {
        const held = existing?.manualExpiry;
        let expiry = requested;
        if (requested && held && new Date(held.observedAt).getTime() > requested.observedAt.getTime()) {
            expiry = { ...requested, observedAt: new Date(held.observedAt) };
        }
        return expiry;
    }

    /**
     * Validate a batch of addresses for read lookups, dropping duplicates.
     *
     * @param addresses - Caller-supplied addresses.
     * @returns Validated distinct addresses.
     */
    private normalizeAddresses(addresses: string[]): string[] {
        if (addresses.length > MAX_BATCH) {
            throw new Error(`Batch exceeds ${MAX_BATCH} addresses`);
        }
        return [...new Set(addresses.map((address) => this.requireAddress(address)))];
    }

    /**
     * Validate a batch of tag values for read lookups, dropping duplicates.
     *
     * @param tags - Caller-supplied tag values.
     * @returns Validated distinct tag values.
     */
    private normalizeTagValues(tags: string[]): string[] {
        if (tags.length > MAX_BATCH) {
            throw new Error(`Batch exceeds ${MAX_BATCH} tags`);
        }
        // Reads accept reserved-prefix values: the guard exists to stop a
        // human *writing* a machine source's tag, not to stop anyone looking
        // up which addresses carry `ofac:sdn`.
        return [...new Set(tags.map((tag) => this.requireTag(tag, { allowReserved: true })))];
    }

    /**
     * Enforce the base58 TRON address shape; validation failures throw so the
     * HTTP layer can map them to 400s.
     *
     * @param address - Raw caller input.
     * @returns The trimmed, validated address.
     */
    private requireAddress(address: string): string {
        const trimmed = String(address ?? '').trim();
        if (!TRON_ADDRESS_PATTERN.test(trimmed)) {
            throw new Error(`Invalid TRON address: '${trimmed}'`);
        }
        return trimmed;
    }

    /**
     * The `observedAt` an assertion leaves on its element. A live element
     * keeps the newer of its stored date and the assertion's, so a source
     * replaying older evidence never moves the date backwards. An element
     * that is new, or withdrawn and coming back, takes the assertion's date,
     * because the earlier date belongs to a claim that ended. An assertion
     * with no date is evidence seen now.
     *
     * @param liveElement - This source's element on the pair when it is live,
     *   or as this pass last wrote it when the batch repeats the pair; otherwise undefined.
     * @param assertion - The validated assertion.
     * @param now - The reconcile pass's single timestamp.
     * @returns The date to store.
     */
    private resolveObservedAt(
        liveElement: IAddressTagSource | undefined,
        assertion: IAddressTagAssertion,
        now: Date
    ): Date {
        const incoming = assertion.observedAt ?? now;
        const stored = liveElement ? new Date(liveElement.observedAt) : undefined;
        return stored && stored.getTime() > incoming.getTime() ? stored : incoming;
    }

    /**
     * One source's element on a stored document, or undefined when the
     * document is absent or the source never asserted it.
     */
    private findSourceElement(doc: IAddressTagDocument | undefined, sourceId: string): IAddressTagSource | undefined {
        return (doc?.sources ?? []).find((element) => element.id === sourceId);
    }

    /**
     * Log one expired tag as its own info entry, so `/system/logs` and the
     * module's Logs tab show each address that lost a tag to age and the
     * dates that decided it, whichever path withdrew it.
     */
    private logExpired(address: string, tag: string, sourceId: string, observedAt: Date, expiresAfterDays: number): void {
        this.logger.info(
            {
                address,
                tag,
                source: sourceId,
                observedAt: new Date(observedAt).toISOString(),
                expiresAfterDays
            },
            'Address tag expired'
        );
    }

    /**
     * Enforce tag shape through the module's one tag-text rule, which the
     * judgement ledger shares, so every write and read path here checks tag
     * text the same way.
     *
     * @param tag - Raw caller input.
     * @param options - `allowReserved` is set by `syncSource`'s validation and
     *                  by tag-value *reads*, the two paths here for which
     *                  reserved prefixes are legitimate input.
     * @returns The trimmed, validated tag.
     */
    private requireTag(tag: string | undefined, options?: { allowReserved?: boolean }): string {
        return requireTagText(tag, options);
    }

    /**
     * Load the stored records for already-normalized pairs — the uniform return
     * shape for mutations, so callers always receive current persisted state.
     */
    private async findPairs(pairs: IAddressTagPair[]): Promise<IAddressTag[]> {
        const docs = await this.findPairDocuments(pairs);
        return docs.map((doc) => this.toTag(doc));
    }

    /**
     * Load the raw stored documents for a set of pairs in one query. Shared by
     * `findPairs`, which projects them for callers, and `createTags`, which
     * needs the provenance fields before its upserts to describe what changed.
     *
     * @param pairs - Already-normalized pairs to load.
     * @returns The stored documents matching the pairs, sorted by address
     *          then tag; empty when no pairs were given.
     */
    private async findPairDocuments(pairs: IAddressTagPair[]): Promise<IAddressTagDocument[]> {
        let docs: IAddressTagDocument[] = [];
        if (pairs.length > 0) {
            const collection = this.database.getCollection<IAddressTagDocument>(ADDRESS_TAGS_COLLECTION);
            docs = await collection.find({ $or: pairs.map((pair) => ({ address: pair.address, tag: pair.tag })) })
                .sort({ address: 1, tag: 1 })
                .toArray();
        }
        return docs;
    }

    /**
     * Build the Mongo filter for a management search. Shared by the assignment
     * and address-group searches so both agree on what "matches" means — an
     * address matches when its own text or any of its tags contains the term.
     * The liveness filter rides along: these searches match with a regex no
     * index can serve anyway, so `active` narrows the result set here without
     * changing the scan.
     *
     * @param search - Raw caller-supplied search text, possibly absent or blank.
     * @returns A filter matching every live assignment when no usable search
     *          text was given.
     */
    private buildSearchFilter(search?: string): Record<string, unknown> {
        const trimmed = search?.trim();
        if (!trimmed) {
            return { active: true };
        }
        const pattern = { $regex: escapeRegex(trimmed), $options: 'i' };
        return { active: true, $or: [{ address: pattern }, { tag: pattern }] };
    }

    /**
     * Fold a flat, address-sorted document list into one group per address.
     *
     * Iterates the caller's `addresses` array rather than the documents so the
     * result preserves the paged address order the aggregation established,
     * which is what keeps successive "load more" pages contiguous.
     *
     * @param addresses - The page of addresses, already in display order.
     * @param docs - Every stored assignment for those addresses.
     * @returns One group per address, each carrying its full tag list and the
     *          latest `updatedAt` among those tags.
     */
    private groupDocumentsByAddress(addresses: string[], docs: IAddressTagDocument[]): IAddressTagGroup[] {
        const byAddress = new Map<string, IAddressTag[]>(addresses.map((address) => [address, []]));
        for (const doc of docs) {
            byAddress.get(doc.address)?.push(this.toTag(doc));
        }
        const groups: IAddressTagGroup[] = [];
        for (const address of addresses) {
            const tags = byAddress.get(address) ?? [];
            const updatedAt = tags.reduce<Date>(
                (latest, tag) => (tag.updatedAt > latest ? tag.updatedAt : latest),
                tags[0]?.updatedAt ?? new Date(0)
            );
            groups.push({ address, tags, updatedAt });
        }
        return groups;
    }

    /**
     * Clamp a caller-supplied page size into the allowed window.
     *
     * @param limit - Raw caller input, possibly absent.
     * @returns A safe positive limit.
     */
    private clampLimit(limit?: number): number {
        const value = Math.floor(limit ?? DEFAULT_LIST_LIMIT);
        if (!Number.isFinite(value) || value < 1) {
            return DEFAULT_LIST_LIMIT;
        }
        return Math.min(value, MAX_LIST_LIMIT);
    }

    /**
     * Project a stored document onto the public record shape, stripping any
     * storage-only fields (`_id`). Documents written before the
     * `001_add_provenance_fields` migration lack the provenance fields, so
     * absent values default to the migration's own interpretation — a legacy
     * document was typed by an admin, making it a live manual tag with no
     * sources. This is presentation defaulting only; the stored documents are
     * repaired by the migration, not by reads.
     *
     * @param doc - Stored assignment document.
     * @returns The public tag record.
     */
    private toTag(doc: IAddressTagDocument): IAddressTag {
        return {
            address: doc.address,
            tag: doc.tag,
            createdAt: doc.createdAt,
            updatedAt: doc.updatedAt,
            manual: doc.manual ?? true,
            ...(doc.manualExpiry ? { manualExpiry: doc.manualExpiry } : {}),
            active: doc.active ?? true,
            sources: doc.sources ?? []
        };
    }
}

/** Escape regex metacharacters so user search text matches literally and cannot build a pathological pattern. */
function escapeRegex(text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
