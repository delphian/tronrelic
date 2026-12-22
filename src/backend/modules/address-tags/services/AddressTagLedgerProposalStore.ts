/**
 * @fileoverview Storage for judgement ledger entries an AI agent proposed and
 * a curator has not yet decided.
 *
 * An entry in the ledger is permanent, so an agent's entry waits here until a
 * person accepts it. A rejected one stays here and never reaches the ledger.
 */

import type { IDatabaseService } from '@/types';
import { AddressTagProposalStore } from './AddressTagProposalStore.js';
import type { IAddressTagProposal } from './AddressTagProposalStore.js';

/** Physical collection name, following the `module_{id}_{collection}` convention. */
export const ADDRESS_TAG_LEDGER_PROPOSALS_COLLECTION = 'module_address-tags_ledger-proposals';

/**
 * The proposal store bound to the ledger-entry collection. A proposed entry
 * needs no fields of its own, because the judgement is the whole proposal.
 */
export class AddressTagLedgerProposalStore extends AddressTagProposalStore<IAddressTagProposal> {
    /**
     * @param database - Core database service the proposals are stored through.
     */
    constructor(database: IDatabaseService) {
        super(database, ADDRESS_TAG_LEDGER_PROPOSALS_COLLECTION);
    }
}
