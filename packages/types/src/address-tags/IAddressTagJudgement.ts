/**
 * @fileoverview One stored entry in an address's judgement ledger.
 */

import type { AddressTagJudgementConfidence } from './AddressTagJudgementConfidence.js';
import type { AddressTagJudgementDecision } from './AddressTagJudgementDecision.js';
import type { IAddressTagJudgementAuthor } from './IAddressTagJudgementAuthor.js';
import type { IAddressTagJudgementEvidence } from './IAddressTagJudgementEvidence.js';
import type { IAddressTagJudgementProposal } from './IAddressTagJudgementProposal.js';
import type { IAddressTagRecordedChange } from './IAddressTagRecordedChange.js';

/**
 * An entry as the ledger stores and returns it.
 *
 * Most entries are judgements a person or agent wrote. An entry whose
 * `decision` is `change` was recorded automatically when a tag changed: it
 * states what happened and carries `change`, but holds no opinion on whether
 * the tag is right, so it has no confidence and is never superseded.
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
    /** What was decided, or `change` for an automatic record of a tag change. */
    decision: AddressTagJudgementDecision | 'change';
    /** Why it was decided; for a `change`, a sentence saying what happened. */
    reasoning: string;
    /** The evidence the reasoning rests on. */
    evidence: IAddressTagJudgementEvidence[];
    /** How sure the author was; absent on a `change`, which is a fact and not a view. */
    confidence?: AddressTagJudgementConfidence;
    /** Ids of earlier entries on the same address that this one revises. */
    supersedes: string[];
    /** Who wrote it. */
    author: IAddressTagJudgementAuthor;
    /** Present when the entry came from an agent's proposal a curator decided. */
    proposal?: IAddressTagJudgementProposal;
    /** What happened to the tag; present exactly when `decision` is `change`. */
    change?: IAddressTagRecordedChange;
    /** When the entry was written. */
    createdAt: Date;
}
