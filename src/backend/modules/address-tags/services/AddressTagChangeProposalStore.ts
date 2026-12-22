/**
 * @fileoverview Storage for tag changes an AI agent proposed and a curator
 * has not yet decided.
 *
 * The decision writes the agent's reasoning into the judgement ledger whether
 * the change is approved or rejected, so this record is the working copy and
 * the ledger is the permanent one.
 */

import type { IAddressTagManualExpiry, IDatabaseService } from '@/types';
import { AddressTagProposalStore } from './AddressTagProposalStore.js';
import type { IAddressTagProposal } from './AddressTagProposalStore.js';

/** Physical collection name, following the `module_{id}_{collection}` convention. */
export const ADDRESS_TAG_CHANGE_PROPOSALS_COLLECTION = 'module_address-tags_tag-change-proposals';

/** One stored tag-change proposal. */
export interface IAddressTagChangeProposal extends IAddressTagProposal {
    /** Base58 address the change is for. */
    address: string;
    /** The one tag to add or remove. */
    tag: string;
    /** Whether the agent asked to add the tag or remove it. */
    action: 'add' | 'remove';
    /** When an added tag should expire. Absent when it never should, and on a removal. */
    expiry?: IAddressTagManualExpiry;
}

/** The proposal store bound to the tag-change collection. */
export class AddressTagChangeProposalStore extends AddressTagProposalStore<IAddressTagChangeProposal> {
    /**
     * @param database - Core database service the proposals are stored through.
     */
    constructor(database: IDatabaseService) {
        super(database, ADDRESS_TAG_CHANGE_PROPOSALS_COLLECTION);
    }
}
