/**
 * @fileoverview How a curator decided the tag change a judgement came with.
 */

/**
 * The outcome of a proposed tag change, carried on the judgement written when
 * a curator decided it.
 *
 * An agent proposes a tag change together with its reasoning, and an admin
 * approves or rejects it in the curation queue. The judgement is written at
 * that decision either way, so a later reader can see that the change was
 * proposed, why, and whether it was accepted. A rejected proposal's decision
 * word is what the agent asked for, not what happened.
 */
export interface IAddressTagJudgementProposal {
    /** Id of the stored proposal the curation queue held. */
    id: string;
    /** Whether the proposal asked to add the tag or remove it. */
    action: 'add' | 'remove';
    /** What the curator decided. */
    outcome: 'approved' | 'rejected';
    /** Better Auth user id of the curator, or `system:service-token`. */
    decidedBy: string;
}
