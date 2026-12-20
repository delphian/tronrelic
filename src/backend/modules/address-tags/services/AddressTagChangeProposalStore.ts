/**
 * @fileoverview Storage for tag changes an AI agent proposed and a curator
 * has not yet decided.
 *
 * An agent's proposal to add or remove a tag waits in the central curation
 * queue, which holds only a reference. The proposal itself, with the agent's
 * reasoning and evidence, is kept here until a curator decides it. The decision
 * writes the reasoning into the judgement ledger either way, so this record is
 * the working copy and the ledger is the permanent one.
 */

import { randomUUID } from 'node:crypto';
import type { IAddressTagJudgementAuthor, IAddressTagJudgementInput, IDatabaseService } from '@/types';
import { SYSTEM_DECIDER_PREFIX } from '@/types';

/** Physical collection name, following the `module_{id}_{collection}` convention. */
export const ADDRESS_TAG_CHANGE_PROPOSALS_COLLECTION = 'module_address-tags_tag-change-proposals';

/**
 * Where a proposal stands: waiting, decided one way or the other, or abandoned
 * because its curation hold failed. An abandoned proposal is kept for the
 * audit trail but holds no review slot, because normally no curator will ever
 * see it to decide it.
 */
export type AddressTagChangeProposalStatus = 'proposed' | 'approved' | 'rejected' | 'abandoned';

/** Decider recorded on a proposal abandoned because its curation hold failed. */
export const HOLD_FAILED_DECIDED_BY = `${SYSTEM_DECIDER_PREFIX}hold-failed`;

/** One stored tag-change proposal. */
export interface IAddressTagChangeProposal {
    /** Proposal id, which the curation item's ref carries as `proposalId`. */
    id: string;
    /** Base58 address the change is for. */
    address: string;
    /** The one tag to add or remove. */
    tag: string;
    /** Whether the agent asked to add the tag or remove it. */
    action: 'add' | 'remove';
    /** The judgement the agent wrote, already validated, written to the ledger at decision time. */
    judgement: IAddressTagJudgementInput;
    /** The agent that proposed it, from the tool call's trusted context. */
    proposer: IAddressTagJudgementAuthor;
    /** Where the proposal stands. */
    status: AddressTagChangeProposalStatus;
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
export type IAddressTagChangeProposalInput = Pick<IAddressTagChangeProposal, 'address' | 'tag' | 'action' | 'judgement' | 'proposer'>;

/**
 * Inserts, reads, and decides tag-change proposals.
 *
 * A utility the module constructs in `init()` and shares between the propose
 * tool and the curation type, rather than a service of its own.
 */
export class AddressTagChangeProposalStore {
    /**
     * @param database - Core database service the proposals are stored through.
     */
    constructor(private readonly database: IDatabaseService) {}

    /**
     * Create the unique id index and the index the pending count reads.
     */
    public async ensureIndexes(): Promise<void> {
        await this.database.createIndex(ADDRESS_TAG_CHANGE_PROPOSALS_COLLECTION, { id: 1 }, { unique: true });
        await this.database.createIndex(ADDRESS_TAG_CHANGE_PROPOSALS_COLLECTION, { status: 1, createdAt: -1 }, {});
    }

    /**
     * Store a new proposal as waiting for a curator.
     *
     * @param input - The validated proposal.
     * @returns The stored proposal with its id, status, and time.
     */
    public async insert(input: IAddressTagChangeProposalInput): Promise<IAddressTagChangeProposal> {
        const stored: IAddressTagChangeProposal = { ...input, id: randomUUID(), status: 'proposed', createdAt: new Date() };
        // A copy is inserted because the driver adds `_id` to the object it is given.
        await this.collection().insertOne({ ...stored });
        return stored;
    }

    /**
     * Read one proposal.
     *
     * @param id - Proposal id from the curation item's ref.
     * @returns The proposal, or null when none has the id.
     */
    public async get(id: string): Promise<IAddressTagChangeProposal | null> {
        return this.collection().findOne({ id }, { projection: { _id: 0 } });
    }

    /**
     * Count proposals still waiting, so the propose tool can refuse once the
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
     * Mark a waiting proposal decided, in one atomic step, so two commits of
     * the same decision cannot both apply it.
     *
     * An abandoned proposal can be claimed too. It is normally one that never
     * reached the queue, so nothing decides it, but a hold can fail after its
     * queue item landed; that item is real, and a curator deciding it must not
     * be a silent no-op.
     *
     * @param id - Proposal id.
     * @param status - The curator's decision.
     * @param decidedBy - The curator's id.
     * @returns The proposal as decided, or null when it was not waiting.
     */
    public async claimDecision(id: string, status: 'approved' | 'rejected', decidedBy: string): Promise<IAddressTagChangeProposal | null> {
        return this.collection().findOneAndUpdate(
            { id, status: { $in: ['proposed', 'abandoned'] } },
            { $set: { status, decidedBy, decidedAt: new Date() } },
            { returnDocument: 'after', projection: { _id: 0 } }
        );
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

    /** The proposals collection, typed. */
    private collection() {
        return this.database.getCollection<IAddressTagChangeProposal>(ADDRESS_TAG_CHANGE_PROPOSALS_COLLECTION);
    }
}
