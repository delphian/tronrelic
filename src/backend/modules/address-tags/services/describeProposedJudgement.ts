/**
 * @fileoverview The review-screen fields every agent proposal shares.
 *
 * A curator weighs a proposed tag change and a proposed ledger entry on the
 * same things: who proposed it, how sure they were, what was decided before,
 * and what evidence they cite. Both curation types build those fields here.
 */

import type { IContentDescriptorField } from '@/types';
import type { IAddressTagProposal } from './AddressTagProposalStore.js';

/**
 * Describe the judgement behind a proposal, apart from its reasoning, which
 * the queue shows as the item's body.
 *
 * @param proposal - The stored proposal.
 * @returns One field per fact, then one per evidence item.
 */
export function describeProposedJudgement(proposal: IAddressTagProposal): IContentDescriptorField[] {
    const { judgement, proposer } = proposal;
    const fields: IContentDescriptorField[] = [
        { label: 'Confidence', value: judgement.confidence },
        { label: 'Proposed by', value: `${proposer.kind} ${proposer.id}${proposer.trigger ? ` via ${proposer.trigger}` : ''}` },
        { label: 'Earlier judgements', value: `/system/address-tags?tab=judgements&address=${judgement.address}` }
    ];
    if (judgement.supersedes && judgement.supersedes.length > 0) {
        fields.push({ label: 'Revises judgements', value: judgement.supersedes.join(', ') });
    }
    (judgement.evidence ?? []).forEach((item, index) => {
        fields.push({ label: `Evidence ${index + 1} (${item.kind})`, value: item.note ? `${item.ref} — ${item.note}` : item.ref });
    });
    return fields;
}
