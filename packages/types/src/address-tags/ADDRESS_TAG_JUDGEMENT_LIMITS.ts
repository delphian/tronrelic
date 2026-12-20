/**
 * @fileoverview Size limits on one judgement and on one ledger read.
 *
 * The backend refuses an entry past these limits and the admin form stops the
 * operator before they reach them, so both read the numbers from here. The
 * limits exist because every entry is kept for good and is read back by AI
 * agents, so an oversized one costs storage forever and context on every read.
 */

/** Size limits shared by judgement validation and the admin form. */
export const ADDRESS_TAG_JUDGEMENT_LIMITS = {
    /** Longest reasoning text, in characters. */
    reasoningMaxLength: 4000,
    /** Most tags one judgement may concern. */
    tagsMax: 20,
    /** Most evidence items one judgement may cite. */
    evidenceMax: 20,
    /** Longest evidence reference, in characters. */
    evidenceRefMaxLength: 500,
    /** Longest note on one evidence item, in characters. */
    evidenceNoteMaxLength: 500,
    /** Most earlier judgements one judgement may supersede. */
    supersedesMax: 20,
    /** Judgements one ledger read returns when the caller does not say. */
    pageDefault: 50,
    /** Most judgements one ledger read returns. */
    pageMax: 200
} as const;
