/**
 * @fileoverview The live account facts the counterparty check grades.
 *
 * Kept free of TronGrid's wire shape so the check's tests can supply plain
 * values and the source behind it can change without touching the grading.
 */

/**
 * What a live account lookup says about one address.
 */
export interface ICounterpartyAccountFacts {
    /** False when the chain has no account record, meaning nobody has activated the address. */
    exists: boolean;
    /** True when the address is a deployed smart contract. */
    contract: boolean;
    /** When the account was created, in epoch milliseconds, when the chain reports it. */
    createdAtMs?: number;
    /**
     * The owner permission, or null when the account has none recorded. An
     * ordinary account that never changed its permissions has the default:
     * its own key alone, weight 1, threshold 1.
     */
    owner: { threshold: string; keys: Array<{ address: string | null; weight: string }> } | null;
}
