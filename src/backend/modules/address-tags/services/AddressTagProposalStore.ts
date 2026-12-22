/**
 * @fileoverview Storage for what an AI agent proposed and a curator has not
 * yet decided, shared by proposed tag changes and proposed ledger entries.
 *
 * The central curation queue holds only a reference, so the proposal itself is
 * kept here. Both kinds move through the same states and need the same guards
 * against a double decision and against a failed hold, so those live in this
 * one class and each kind adds only its own fields and collection.
 */

import { randomUUID } from 'node:crypto';
import type { IAddressTagJudgementAuthor, IAddressTagJudgementInput, IDatabaseService } from '@/types';
import { SYSTEM_DECIDER_PREFIX } from '@/types';

/**
 * Where a proposal stands: waiting, decided one way or the other, or abandoned
 * because its curation hold failed. An abandoned proposal is kept for the
 * audit trail but holds no review slot, because normally no curator will ever
 * see it to decide it.
 */
export type AddressTagProposalStatus = 'proposed' | 'approved' | 'rejected' | 'abandoned';

/** Decider recorded on a proposal abandoned because its curation hold failed. */
export const HOLD_FAILED_DECIDED_BY = `${SYSTEM_DECIDER_PREFIX}hold-failed`;

/** The fields every stored proposal has, whatever it proposes. */
export interface IAddressTagProposal {
    /** Proposal id, which the curation item's ref carries as `proposalId`. */
    id: string;
    /** The judgement the agent wrote, already validated, as the ledger would store it. */
    judgement: IAddressTagJudgementInput;
    /** The agent that proposed it, from the tool call's trusted context. */
    proposer: IAddressTagJudgementAuthor;
    /** Where the proposal stands. */
    status: AddressTagProposalStatus;
    /** When it was proposed. */
    createdAt: Date;
    /** When a curator decided it. */
    decidedAt?: Date;
    /** Better Auth user id of the curator, or `system:service-token`. */
    decidedBy?: string;
    /** Ledger id of the judgement written at the decision, once written. */
    judgementId?: string;
}

/** What a caller supplies to store a proposal; the store adds the rest. */
export type AddressTagProposalInput<T extends IAddressTagProposal> =
    Omit<T, 'id' | 'status' | 'createdAt' | 'decidedAt' | 'decidedBy' | 'judgementId'>;

/**
 * Inserts, reads, and decides proposals of one kind.
 *
 * A utility the module constructs in `init()` and shares between a propose
 * tool and its curation type, rather than a service of its own.
 */
export class AddressTagProposalStore<T extends IAddressTagProposal> {
    /**
     * @param database - Core database service the proposals are stored through.
     * @param collectionName - Physical collection holding this kind of proposal.
     */
    constructor(
        private readonly database: IDatabaseService,
        private readonly collectionName: string
    ) {}

    /**
     * Create the unique id index and the index the pending count reads.
     */
    public async ensureIndexes(): Promise<void> {
        await this.database.createIndex(this.collectionName, { id: 1 }, { unique: true });
        await this.database.createIndex(this.collectionName, { status: 1, createdAt: -1 }, {});
    }

    /**
     * Store a new proposal as waiting for a curator.
     *
     * @param input - The validated proposal.
     * @returns The stored proposal with its id, status, and time.
     */
    public async insert(input: AddressTagProposalInput<T>): Promise<T> {
        const stored = { ...input, id: randomUUID(), status: 'proposed', createdAt: new Date() } as unknown as T;
        // A copy is inserted because the driver adds `_id` to the object it is given.
        await this.collection().insertOne({ ...stored } as IAddressTagProposal);
        return stored;
    }

    /**
     * Read one proposal.
     *
     * @param id - Proposal id from the curation item's ref.
     * @returns The proposal, or null when none has the id.
     */
    public async get(id: string): Promise<T | null> {
        return await this.collection().findOne({ id }, { projection: { _id: 0 } }) as unknown as T | null;
    }

    /**
     * Count proposals still waiting, so a propose tool can refuse once the
     * queue is full rather than let a looping agent flood it.
     *
     * @returns Number of proposals with status `proposed`.
     */
    public async countProposed(): Promise<number> {
        return this.collection().countDocuments({ status: 'proposed' });
    }

    /**
     * Abandon a proposal whose curation hold failed, so one that no curator can
     * see stops occupying one of the limited review slots. Without this a run
     * of hold failures blocks every new proposal while the queue is empty.
     *
     * The write is conditional on the proposal still being `proposed`, because
     * a hold can also fail after the queue item has landed and even after its
     * decision was claimed; that decision must stand.
     *
     * @param id - Proposal id.
     * @returns True when this call abandoned it, false when it was already decided.
     */
    public async abandon(id: string): Promise<boolean> {
        const updated = await this.collection().findOneAndUpdate(
            { id, status: 'proposed' },
            { $set: { status: 'abandoned', decidedBy: HOLD_FAILED_DECIDED_BY, decidedAt: new Date() } },
            { returnDocument: 'after', projection: { _id: 0 } }
        );
        return updated !== null;
    }

    /**
     * Take a proposal to commit a curator's decision on, in one atomic step, so
     * two commits of the same decision cannot both apply it.
     *
     * An abandoned proposal can be claimed too. It is normally one that never
     * reached the queue, so nothing decides it, but a hold can fail after its
     * queue item landed; that item is real, and a curator deciding it must not
     * be a silent no-op. A proposal already decided the same way with no
     * judgement recorded is also returned, so a repeated commit finishes work
     * an earlier one left partway.
     *
     * @param id - Proposal id.
     * @param status - The curator's decision.
     * @param decidedBy - The curator's id.
     * @returns The proposal to act on, or null when there is nothing left to do.
     */
    public async claimDecision(id: string, status: 'approved' | 'rejected', decidedBy: string): Promise<T | null> {
        let claimed = await this.collection().findOneAndUpdate(
            { id, status: { $in: ['proposed', 'abandoned'] } },
            { $set: { status, decidedBy, decidedAt: new Date() } },
            { returnDocument: 'after', projection: { _id: 0 } }
        ) as unknown as T | null;
        if (!claimed) {
            const existing = await this.get(id);
            claimed = existing && existing.status === status && !existing.judgementId ? existing : null;
        }
        return claimed;
    }

    /**
     * Record the ledger entry a decision wrote, which is what marks the
     * decision as fully applied.
     *
     * @param id - Proposal id.
     * @param judgementId - Id of the judgement written to the ledger.
     */
    public async recordJudgement(id: string, judgementId: string): Promise<void> {
        await this.collection().updateOne({ id, judgementId: { $exists: false } }, { $set: { judgementId } });
    }

    /**
     * The collection, typed by the shared fields. The driver's filter types do
     * not resolve against a type parameter, and every query here uses only
     * these fields.
     */
    private collection() {
        return this.database.getCollection<IAddressTagProposal>(this.collectionName);
    }
}
