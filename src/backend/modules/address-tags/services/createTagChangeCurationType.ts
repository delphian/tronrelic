/**
 * @fileoverview The `address-tags:tag-change` curation type — how an AI
 * agent's proposal to add or remove a tag waits for a human.
 *
 * A tag is shown on every address chip on the site, so an agent cannot change
 * one directly. Its proposal is stored with its reasoning and held in the
 * central curation queue at `/system/curation`. A tag change is data rather
 * than content the platform publishes, so it uses an `ICurationType` directly.
 *
 * An approval writes the agent's reasoning into the address's judgement
 * ledger. A rejection means the curator judged the entry inappropriate: it is
 * stored marked `rejected` so an admin can audit it, and ledger reads leave it
 * out unless asked. It says nothing about whether the claim is true. A finding
 * that a claim is false is an entry of its own, with its reasons.
 */

import type { IAddressTagService, IContentDescriptor, IContentDescriptorField, ICurationType, ISystemLogService } from '@/types';
import { getAddressTagExpiresAt } from '@/types';
import { SERVICE_TOKEN_ACTOR_ID } from '../../../services/content-actor.js';
import type { AddressTagChangeProposalStore, IAddressTagChangeProposal } from './AddressTagChangeProposalStore.js';
import type { AddressTagJudgementLedger } from './AddressTagJudgementLedger.js';
import { describeProposedJudgement } from './describeProposedJudgement.js';
import { hasExpired } from './requireManualExpiry.js';

/** Curation type id; the propose tool binds its `curationTypeId` to it. */
export const TAG_CHANGE_CURATION_TYPE_ID = 'address-tags:tag-change';

/** What the curation type needs from the module. */
export interface ITagChangeCurationTypeDependencies {
    /** Where proposals are stored; the opaque `{ proposalId }` ref resolves here. */
    proposals: AddressTagChangeProposalStore;
    /** The tag service an approved change is applied through, attributed to the curator. */
    tags: IAddressTagService;
    /** The ledger the agent's reasoning is written to at the decision. */
    ledger: AddressTagJudgementLedger;
    /** Module-scoped logger for decision diagnostics. */
    logger: ISystemLogService;
}

/**
 * Whether a proposal waited so long that its tag's lifetime is already over.
 * Such a tag must not go live, so the queue says so before the decision, the
 * approval adds nothing, and the ledger entry's outcome is `lapsed`.
 */
function hasLapsed(proposal: IAddressTagChangeProposal): boolean {
    return proposal.expiry !== undefined && hasExpired(proposal.expiry.observedAt, proposal.expiry.expiresAfterDays, new Date());
}

/**
 * State when a proposed tag would expire, in words a curator can judge
 * without doing the date arithmetic.
 *
 * @param proposal - The stored proposal to add a tag.
 * @returns The expiry date with what it is counted from, or `Never`.
 */
function describeExpiry(proposal: IAddressTagChangeProposal): string {
    const expiry = proposal.expiry;
    let text = 'Never';
    if (expiry) {
        const days = expiry.expiresAfterDays === 1 ? '1 day' : `${expiry.expiresAfterDays} days`;
        const date = getAddressTagExpiresAt(expiry.observedAt, expiry.expiresAfterDays).toISOString().slice(0, 10);
        text = `${date} UTC, ${days} after the newest evidence, seen ${new Date(expiry.observedAt).toISOString().slice(0, 10)}`;
        if (hasLapsed(proposal)) {
            text += '. This date has passed, so approving adds no tag';
        }
    }
    return text;
}

/**
 * Describe the parts of a proposal a curator weighs, beside the reasoning.
 *
 * @param proposal - The stored proposal.
 * @returns The change's own fields, then the ones every proposal shares.
 */
function describeProposal(proposal: IAddressTagChangeProposal): IContentDescriptorField[] {
    return [
        { label: 'Address', value: proposal.address },
        { label: 'Tag', value: proposal.tag },
        { label: 'Change', value: proposal.action === 'add' ? 'Add the tag' : 'Remove the tag' },
        ...(proposal.action === 'add' ? [{ label: 'Expires', value: describeExpiry(proposal) }] : []),
        ...describeProposedJudgement(proposal)
    ];
}

/**
 * Build the `address-tags:tag-change` curation type.
 *
 * @param deps - Proposal storage, the tag service, the ledger, and a logger.
 * @returns The curation type to register on the core `'curation'` service.
 */
export function createTagChangeCurationType(deps: ITagChangeCurationTypeDependencies): ICurationType {
    const { proposals, tags, ledger, logger } = deps;
    return {
        typeId: TAG_CHANGE_CURATION_TYPE_ID,
        label: 'Address Tag Change',
        decisionStatus: { approved: 'approved', rejected: 'rejected' },
        // A tag change is data, not published content, so an approval must not
        // reach reactors bound to `content.published`.
        announcesPublication: false,

        /**
         * Render a held proposal for the review screen: what would change, the
         * agent's reasoning, and the evidence it cites.
         *
         * @param ref - `{ proposalId }`, as the propose tool held it.
         * @returns The descriptor the curation queue renders.
         */
        describe: async (ref): Promise<IContentDescriptor> => {
            const proposal = await proposals.get(String(ref.proposalId ?? ''));
            let descriptor: IContentDescriptor;
            if (!proposal) {
                descriptor = { title: 'Address tag change (unavailable)', body: 'The proposal no longer exists.' };
            } else {
                const verb = proposal.action === 'add' ? 'Add' : 'Remove';
                descriptor = {
                    title: `${verb} tag "${proposal.tag}" ${proposal.action === 'add' ? 'to' : 'from'} ${proposal.address}`,
                    summary: 'Approving changes the tag and records the reasoning below in the address\'s judgement ledger. ' +
                        'Rejecting changes no tag. The entry is kept for audit, marked rejected, and agents do not see it unless they ask for rejected ones. ' +
                        'If the claim is false and later investigators should know, record that yourself on the Judgements tab. ' +
                        'Read the earlier judgements on this address, at the admin path under Earlier judgements below, before deciding.',
                    body: proposal.judgement.reasoning,
                    details: describeProposal(proposal),
                    editable: false
                };
            }
            return descriptor;
        },

        /**
         * Commit a curator's decision: apply an approved tag change as the
         * curator, then write the agent's judgement with the outcome.
         *
         * Curation records the decision before calling this and does not roll
         * it back on failure, so this must be safe to run again. Nothing calls
         * it again on its own: core decides a queue item once and refuses any
         * later decision on an item that is no longer pending, so a failure
         * here leaves the decision recorded and the work unfinished until an
         * operator repairs it by hand on `/system/address-tags`. The error log
         * below names the proposal so the module's Logs tab shows which one.
         * The proposal is still claimed atomically, and a repeat that finds it
         * already decided the same way with no judgement recorded finishes the
         * work, because the tag writes are idempotent. Anything else already
         * decided is a no-op.
         *
         * @param ref - `{ proposalId }`.
         * @param patch - `{ status: 'approved' | 'rejected' }` from the decision.
         * @param context - The curator's id, absent for the service token.
         */
        applyEdit: async (ref, patch, context): Promise<void> => {
            const proposalId = String(ref.proposalId ?? '');
            if (typeof patch.status !== 'string') {
                throw new Error('A tag-change proposal cannot be edited in the queue. Reject it, and record your own judgement on /system/address-tags');
            }
            if (patch.status !== 'approved' && patch.status !== 'rejected') {
                throw new Error(`Unsupported tag-change status transition: '${patch.status}'`);
            }
            const status = patch.status;
            const decidedBy = context?.actorId ?? SERVICE_TOKEN_ACTOR_ID;
            const proposal = await proposals.claimDecision(proposalId, status, decidedBy);
            if (!proposal) {
                logger.warn({ proposalId, status }, 'Tag-change decision no-op: proposal missing or already decided');
            } else {
                // Worked out once, so the write and the ledger entry agree on
                // whether a tag was added.
                const lapsed = status === 'approved' && proposal.action === 'add' && hasLapsed(proposal);
                try {
                    if (status === 'approved') {
                        const pair = [{ address: proposal.address, tag: proposal.tag }];
                        if (lapsed) {
                            logger.warn(
                                { proposalId, address: proposal.address, tag: proposal.tag, expiry: proposal.expiry },
                                'Approved address tag not added: its expiry had already passed'
                            );
                        } else if (proposal.action === 'add') {
                            // Null rather than nothing for a permanent tag, so
                            // the result matches the "Expires: Never" the
                            // curator approved even if the tag has gained an
                            // expiry in the meantime.
                            await tags.createTags(
                                [{ ...pair[0], ...(proposal.expiry ?? { expiresAfterDays: null }) }],
                                proposal.decidedBy ?? decidedBy
                            );
                        } else {
                            await tags.deleteTags(pair, proposal.decidedBy ?? decidedBy);
                        }
                    }
                    const judgement = await ledger.appendJudgement(proposal.judgement, proposal.proposer, {
                        id: proposal.id,
                        action: proposal.action,
                        outcome: lapsed ? 'lapsed' : status,
                        decidedBy: proposal.decidedBy ?? decidedBy
                    });
                    await proposals.recordJudgement(proposal.id, judgement.id);
                    logger.info(
                        { proposalId, status, lapsed, address: proposal.address, tag: proposal.tag, action: proposal.action, judgementId: judgement.id, decidedBy },
                        'Curation decision applied to address tag change'
                    );
                } catch (error) {
                    // The curator gets a 502 from the queue, but the item is
                    // terminal and core never commits it again, so this line is
                    // the lasting record of which decision stopped partway. A
                    // proposal left decided with no `judgementId` is the one to
                    // repair: check whether the tag is live, then record the
                    // judgement by hand.
                    logger.error(
                        { error, proposalId, status, address: proposal.address, tag: proposal.tag, action: proposal.action, decidedBy },
                        'Curation decision on an address tag change failed partway; finish it by hand on /system/address-tags'
                    );
                    throw error;
                }
            }
        }
    };
}
