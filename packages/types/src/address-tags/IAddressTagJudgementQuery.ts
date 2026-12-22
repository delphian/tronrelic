/**
 * @fileoverview Which part of an address's judgement ledger to read.
 */

/**
 * A read of one address's ledger, newest entry first. The ledger is read one
 * address at a time because its purpose is the history behind one address's
 * tags; there is no read across addresses.
 */
export interface IAddressTagJudgementQuery {
    /** Base58 TRON address whose ledger to read. */
    address: string;
    /** Keep only entries that concern this exact tag. */
    tag?: string;
    /**
     * Also return entries from rejected tag-change proposals. Left out by
     * default, because a rejection means an admin judged the entry
     * inappropriate, so its reasoning must not be read as part of the
     * address's history.
     */
    includeRejected?: boolean;
    /** Most entries to return; see `ADDRESS_TAG_JUDGEMENT_LIMITS`. */
    limit?: number;
    /** Entries to skip from the newest end, for paging. */
    skip?: number;
}
