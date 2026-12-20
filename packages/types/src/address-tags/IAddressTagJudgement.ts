/**
 * @fileoverview One stored entry in an address's judgement ledger.
 */

import type { AddressTagJudgementConfidence } from './AddressTagJudgementConfidence.js';
import type { AddressTagJudgementDecision } from './AddressTagJudgementDecision.js';
import type { IAddressTagJudgementAuthor } from './IAddressTagJudgementAuthor.js';
import type { IAddressTagJudgementEvidence } from './IAddressTagJudgementEvidence.js';
import type { IAddressTagJudgementProposal } from './IAddressTagJudgementProposal.js';

/**
 * A judgement as the ledger stores and returns it.
 *
 * The ledger is append-only: an entry is never edited or deleted after it is
 * written. A decision changes only when a later entry lists this one in its
 * `supersedes`, so the reasoning that led to each past state of a tag stays
 * readable. That record is what keeps a tag from being added and removed over
 * and over: whoever looks next can see that the question was already decided,
 * and on what evidence.
 */
export interface IAddressTagJudgement {
    /** Ledger id of the entry, which later entries cite in `supersedes`. */
    id: string;
    /** Base58 TRON address the judgement is about. */
    address: string;
    /** The tags the decision concerns; empty for a note about the whole address. */
    tags: string[];
    /** What was decided. */
    decision: AddressTagJudgementDecision;
    /** Why it was decided. */
    reasoning: string;
    /** The evidence the reasoning rests on. */
    evidence: IAddressTagJudgementEvidence[];
    /** How sure the author was. */
    confidence: AddressTagJudgementConfidence;
    /** Ids of earlier entries on the same address that this one revises. */
    supersedes: string[];
    /** Who wrote it. */
    author: IAddressTagJudgementAuthor;
    /** Present when the entry came from a proposed tag change a curator decided. */
    proposal?: IAddressTagJudgementProposal;
    /** When the entry was written. */
    createdAt: Date;
}
