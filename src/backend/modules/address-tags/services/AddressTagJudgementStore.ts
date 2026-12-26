/**
 * @fileoverview Append-only storage for the address judgement ledger.
 *
 * A judgement records why a tag on an address was added, removed, or left
 * alone. The ledger only works if past reasoning cannot quietly change, so this
 * class can insert and read entries and has no method that updates or deletes
 * one. A decision is revised by inserting a new entry that lists the old one in
 * `supersedes`. The automatic record of each tag change is stored in the same
 * collection, so one read returns an address's changes and the reasons for
 * them in order.
 *
 * This class only stores. `AddressTagJudgementLedger` validates every judgement
 * before it reaches here, and `AddressTagService` validates the tags in a
 * recorded change.
 */

import { randomUUID } from 'node:crypto';
import type { IAddressTagJudgement, IDatabaseService } from '@/types';

/** Physical collection name, following the `module_{id}_{collection}` convention. */
export const ADDRESS_TAG_JUDGEMENTS_COLLECTION = 'module_address-tags_judgements';

/** Stored document shape; the same as the public record, which carries its own `id`. */
type IAddressTagJudgementDocument = IAddressTagJudgement;

/** One page of an address's entries before the superseded map is added. */
interface IAddressTagJudgementRows {
    /** The entries on the page, newest first. */
    judgements: IAddressTagJudgement[];
    /** Every entry matching the filter. */
    total: number;
}

/**
 * Inserts and reads judgements in their own collection.
 *
 * A utility owned by `AddressTagService`, which constructs it with the
 * database it was given, rather than a service of its own.
 */
export class AddressTagJudgementStore {
    /**
     * @param database - Core database service the ledger is stored through.
     */
    constructor(private readonly database: IDatabaseService) {}

    /**
     * Create the indexes every ledger read uses: the unique id, an address's
     * entries newest first, the same narrowed to one tag, and the reverse
     * lookup from an entry to the later ones that supersede it.
     */
    public async ensureIndexes(): Promise<void> {
        await this.database.createIndex(ADDRESS_TAG_JUDGEMENTS_COLLECTION, { id: 1 }, { unique: true });
        await this.database.createIndex(ADDRESS_TAG_JUDGEMENTS_COLLECTION, { address: 1, createdAt: -1 }, {});
        await this.database.createIndex(ADDRESS_TAG_JUDGEMENTS_COLLECTION, { address: 1, tags: 1, createdAt: -1 }, {});
        await this.database.createIndex(ADDRESS_TAG_JUDGEMENTS_COLLECTION, { address: 1, supersedes: 1 }, {});
    }

    /**
     * Add one already-validated entry to the ledger, giving it an id and the
     * time of writing.
     *
     * @param entry - The validated entry without its id or time.
     * @param now - The time to record as `createdAt`.
     * @returns The stored entry.
     */
    public async insert(entry: Omit<IAddressTagJudgement, 'id' | 'createdAt'>, now: Date): Promise<IAddressTagJudgement> {
        const stored: IAddressTagJudgement = { ...entry, id: randomUUID(), createdAt: now };
        const collection = this.database.getCollection<IAddressTagJudgementDocument>(ADDRESS_TAG_JUDGEMENTS_COLLECTION);
        // A copy is inserted because the driver adds `_id` to the object it is
        // given, and the returned record must not carry a storage field.
        await collection.insertOne({ ...stored });
        return stored;
    }

    /**
     * Read one page of an address's entries, newest first, optionally only
     * those concerning one tag.
     *
     * @param address - Validated base58 address.
     * @param tag - Validated tag to narrow to, or undefined for every entry.
     * @param includeRejected - Whether to return entries from rejected proposals.
     * @param limit - Most entries to return, already clamped.
     * @param skip - Entries to skip from the newest end, already clamped.
     * @returns The page and the total matching the filter.
     */
    public async findPage(
        address: string,
        tag: string | undefined,
        includeRejected: boolean,
        limit: number,
        skip: number
    ): Promise<IAddressTagJudgementRows> {
        const filter: Record<string, unknown> = { address };
        if (tag !== undefined) {
            filter.tags = tag;
        }
        if (!includeRejected) {
            // `$ne` also matches an entry with no `proposal` field.
            filter['proposal.outcome'] = { $ne: 'rejected' };
        }
        const collection = this.database.getCollection<IAddressTagJudgementDocument>(ADDRESS_TAG_JUDGEMENTS_COLLECTION);
        // Changes written in one batch share a timestamp. The entry's own id is
        // random, so it cannot order them; `_id` rises with each insert, which
        // keeps a chain of renames in the order it happened.
        const docs = await collection.find(filter, { projection: { _id: 0 } })
            .sort({ createdAt: -1, _id: -1 })
            .skip(skip)
            .limit(limit)
            .toArray();
        const total = await collection.countDocuments(filter);
        return { judgements: docs.map((doc) => toJudgement(doc)), total };
    }

    /**
     * Which of the given ids are judgements on this address. Used to refuse a
     * `supersedes` list that names an entry that does not exist or belongs to
     * another address, which would make the link meaningless. An automatic
     * `change` entry does not count: it states what happened, and no later
     * view can revise that.
     *
     * @param address - Validated base58 address.
     * @param ids - Candidate entry ids.
     * @returns The ids that exist on the address.
     */
    public async findExistingIds(address: string, ids: string[]): Promise<string[]> {
        let found: string[] = [];
        if (ids.length > 0) {
            const collection = this.database.getCollection<IAddressTagJudgementDocument>(ADDRESS_TAG_JUDGEMENTS_COLLECTION);
            const docs = await collection.find({ address, id: { $in: ids }, decision: { $ne: 'change' } }, { projection: { _id: 0, id: 1 } }).toArray();
            found = docs.map((doc) => doc.id);
        }
        return found;
    }

    /**
     * For each given entry, the later entries on the same address that list
     * it in `supersedes`. Read across the whole ledger rather than one page,
     * so an entry superseded by one on another page is still marked.
     *
     * An entry from a rejected tag-change proposal does not supersede
     * anything, because the curator declined the revision it asked for, and
     * letting it retire the earlier entry would tell the next investigator
     * that a decision nobody reversed no longer stands. A `lapsed` entry is left out for the same reason: its
     * approval wrote no tag, so it reversed nothing.
     *
     * @param address - Validated base58 address.
     * @param ids - The entries to look up.
     * @returns A map from a superseded entry's id to the ids superseding it.
     */
    public async findSuperseding(address: string, ids: string[]): Promise<Record<string, string[]>> {
        const supersededBy: Record<string, string[]> = {};
        if (ids.length > 0) {
            const wanted = new Set(ids);
            const collection = this.database.getCollection<IAddressTagJudgementDocument>(ADDRESS_TAG_JUDGEMENTS_COLLECTION);
            // `$nin` also matches an entry with no `proposal` field, which is
            // every entry an admin wrote by hand.
            const docs = await collection.find(
                { address, supersedes: { $in: ids }, 'proposal.outcome': { $nin: ['rejected', 'lapsed'] } },
                { projection: { _id: 0, id: 1, supersedes: 1 } }
            ).sort({ createdAt: 1, id: 1 }).toArray();
            for (const doc of docs) {
                for (const target of doc.supersedes ?? []) {
                    if (wanted.has(target)) {
                        supersededBy[target] = [...(supersededBy[target] ?? []), doc.id];
                    }
                }
            }
        }
        return supersededBy;
    }
}

/** Copy a stored document onto the public record shape, so nothing storage-only leaves this class. */
function toJudgement(doc: IAddressTagJudgementDocument): IAddressTagJudgement {
    return {
        id: doc.id,
        address: doc.address,
        tags: doc.tags ?? [],
        decision: doc.decision,
        reasoning: doc.reasoning,
        evidence: doc.evidence ?? [],
        ...(doc.confidence ? { confidence: doc.confidence } : {}),
        supersedes: doc.supersedes ?? [],
        author: doc.author,
        ...(doc.proposal ? { proposal: doc.proposal } : {}),
        ...(doc.change ? { change: doc.change } : {}),
        createdAt: doc.createdAt
    };
}
