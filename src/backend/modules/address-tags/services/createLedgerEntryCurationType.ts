/**
 * @fileoverview The `address-tags:ledger-entry` curation type — how an AI
 * agent's proposed judgement ledger entry waits for a human.
 *
 * A ledger entry is never edited or deleted, and every later investigator is
 * told to respect it, so a wrong one written by an agent would keep steering
 * decisions. An agent's entry is therefore held in the central curation queue
 * at `/system/curation` and written only when an admin approves it.
 *
 * A rejection writes nothing. That differs from a rejected tag change, whose
 * reasoning is still recorded: there the curator turned down the change, and
 * here the curator turned down the entry itself.
 */

import type { IContentDescriptor, ICurationType, ISystemLogService } from '@/types';
import { SERVICE_TOKEN_ACTOR_ID } from '../../../services/content-actor.js';
import type { AddressTagJudgementLedger } from './AddressTagJudgementLedger.js';
import type { AddressTagLedgerProposalStore } from './AddressTagLedgerProposalStore.js';
import { describeProposedJudgement } from './describeProposedJudgement.js';

/** Curation type id; the propose-ledger tool binds its `curationTypeId` to it. */
export const LEDGER_ENTRY_CURATION_TYPE_ID = 'address-tags:ledger-entry';

/** What the curation type needs from the module. */
export interface ILedgerEntryCurationTypeDependencies {
    /** Where proposals are stored; the opaque `{ proposalId }` ref resolves here. */
    proposals: AddressTagLedgerProposalStore;
    /** The ledger an approved entry is written to. */
    ledger: AddressTagJudgementLedger;
    /** Module-scoped logger for decision diagnostics. */
    logger: ISystemLogService;
}

/**
 * Build the `address-tags:ledger-entry` curation type.
 *
 * @param deps - Proposal storage, the ledger, and a logger.
 * @returns The curation type to register on the core `'curation'` service.
 */
export function createLedgerEntryCurationType(deps: ILedgerEntryCurationTypeDependencies): ICurationType {
    const { proposals, ledger, logger } = deps;
    return {
        typeId: LEDGER_ENTRY_CURATION_TYPE_ID,
        label: 'Address Ledger Entry',
        decisionStatus: { approved: 'approved', rejected: 'rejected' },
        // The ledger is admin-only data, not published content, so an approval
        // must not reach reactors bound to `content.published`.
        announcesPublication: false,

        /**
         * Render a held entry for the review screen as it would be recorded.
         *
         * @param ref - `{ proposalId }`, as the propose tool held it.
         * @returns The descriptor the curation queue renders.
         */
        describe: async (ref): Promise<IContentDescriptor> => {
            const proposal = await proposals.get(String(ref.proposalId ?? ''));
            let descriptor: IContentDescriptor;
            if (!proposal) {
                descriptor = { title: 'Address ledger entry (unavailable)', body: 'The proposal no longer exists.' };
            } else {
                const { judgement } = proposal;
                descriptor = {
                    title: `Record "${judgement.decision}" in the ledger of ${judgement.address}`,
                    summary: 'Approving writes this entry to the address\'s judgement ledger for good and changes no tag. ' +
                        'Rejecting writes nothing. ' +
                        'Read the earlier judgements on this address, at the admin path under Earlier judgements below, before deciding.',
                    body: judgement.reasoning,
                    details: [
                        { label: 'Address', value: judgement.address },
                        { label: 'Decision', value: judgement.decision },
                        { label: 'Tags', value: judgement.tags && judgement.tags.length > 0 ? judgement.tags.join(', ') : 'None' },
                        ...describeProposedJudgement(proposal)
                    ],
                    editable: false
                };
            }
            return descriptor;
        },

        /**
         * Commit a curator's decision: write an approved entry to the ledger as
         * the agent's, naming the curator who accepted it.
         *
         * Curation records the decision before calling this and never repeats
         * it, so a failure is logged as the one record of an approved entry
         * that was not written.
         *
         * @param ref - `{ proposalId }`.
         * @param patch - `{ status: 'approved' | 'rejected' }` from the decision.
         * @param context - The curator's id, absent for the service token.
         */
        applyEdit: async (ref, patch, context): Promise<void> => {
            const proposalId = String(ref.proposalId ?? '');
            if (typeof patch.status !== 'string') {
                throw new Error('A proposed ledger entry cannot be edited in the queue. Reject it, and record your own judgement on /system/address-tags');
            }
            if (patch.status !== 'approved' && patch.status !== 'rejected') {
                throw new Error(`Unsupported ledger entry status transition: '${patch.status}'`);
            }
            const status = patch.status;
            const decidedBy = context?.actorId ?? SERVICE_TOKEN_ACTOR_ID;
            const proposal = await proposals.claimDecision(proposalId, status, decidedBy);
            if (!proposal) {
                logger.warn({ proposalId, status }, 'Ledger entry decision no-op: proposal missing or already decided');
            } else if (status === 'rejected') {
                logger.info({ proposalId, address: proposal.judgement.address, decidedBy }, 'Proposed address ledger entry rejected; nothing recorded');
            } else {
                try {
                    const judgement = await ledger.appendJudgement(proposal.judgement, proposal.proposer, {
                        id: proposal.id,
                        action: 'record',
                        outcome: status,
                        decidedBy: proposal.decidedBy ?? decidedBy
                    });
                    await proposals.recordJudgement(proposal.id, judgement.id);
                } catch (error) {
                    logger.error(
                        { error, proposalId, address: proposal.judgement.address, decidedBy },
                        'Approved address ledger entry could not be recorded; record it by hand on /system/address-tags'
                    );
                    throw error;
                }
            }
        }
    };
}
