/**
 * @fileoverview What a caller supplies to record one judgement.
 */

import type { AddressTagJudgementConfidence } from './AddressTagJudgementConfidence.js';
import type { AddressTagJudgementDecision } from './AddressTagJudgementDecision.js';
import type { IAddressTagJudgementEvidence } from './IAddressTagJudgementEvidence.js';

/**
 * The parts of a judgement its author writes. The id, the author, and the time
 * are added by the ledger, so a caller cannot choose them.
 */
export interface IAddressTagJudgementInput {
    /** Base58 TRON address the judgement is about. */
    address: string;
    /**
     * The tags the decision concerns. Leave empty for a `note` about the
     * address as a whole. Reserved machine-source tags such as `ofac:` ones
     * are allowed, because reasoning about them is part of what the ledger is
     * for, even though no person or agent can write them.
     */
    tags?: string[];
    /** What was decided. */
    decision: AddressTagJudgementDecision;
    /**
     * The facts about the address that support the decision, in plain
     * sentences. What would disprove it belongs here only when it is specific
     * to this address and can be checked.
     */
    reasoning: string;
    /** The evidence the reasoning rests on. */
    evidence?: IAddressTagJudgementEvidence[];
    /** How sure the author is. */
    confidence: AddressTagJudgementConfidence;
    /**
     * Ids of earlier judgements on the same address that this one revises.
     * Entries are never edited, so this is how a decision is changed: a new
     * entry names the ones it replaces and says what new evidence changed it.
     */
    supersedes?: string[];
}
