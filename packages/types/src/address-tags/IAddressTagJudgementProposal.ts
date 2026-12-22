/**
 * @fileoverview How a curator decided the proposal a judgement came from.
 */

/**
 * The outcome of an agent's proposal, carried on the judgement written when a
 * curator decided it.
 *
 * An agent can propose an entry on its own, with no tag change. Such an entry
 * is written only when approved, so its outcome is always `approved` and names
 * the curator who accepted it.
 *
 * An agent proposes a tag change together with its reasoning, and an admin
 * approves or rejects it in the curation queue. The judgement is written at
 * that decision either way, so a later reader can see that the change was
 * proposed, why, and whether it was accepted. A rejected proposal's decision
 * word is what the agent asked for, not what happened.
 *
 * `lapsed` means the curator approved adding a tag whose expiry had already
 * passed, so no tag was written. It is kept apart from `approved` because a
 * reader who took it for an applied change would believe a tag is live that is
 * not. Like a rejected proposal, it retires none of the entries it names in
 * `supersedes`.
 */
export interface IAddressTagJudgementProposal {
    /** Id of the stored proposal the curation queue held. */
    id: string;
    /** Whether the proposal asked to add the tag, remove it, or only record this entry. */
    action: 'add' | 'remove' | 'record';
    /** What the curator decided, with `lapsed` for an approved add whose expiry had already passed. */
    outcome: 'approved' | 'rejected' | 'lapsed';
    /** Better Auth user id of the curator, or `system:service-token`. */
    decidedBy: string;
}
