/**
 * @fileoverview TronScan's security flags for the checked address.
 *
 * TronScan keeps its own reports of scam addresses, which this deployment
 * has no other way to see. The flags come from TronScan's account security
 * endpoint and are shown as TronScan's claims, not this site's.
 */

/**
 * The flags TronScan reports for one address.
 */
export interface ICounterpartyTronScanDetail {
    /** TronScan lists the address as blacklisted. */
    blacklisted: boolean;
    /** TronScan has seen the address take part in fraudulent transactions. */
    fraudTransactions: boolean;
    /** The address created a token TronScan marks as fraudulent. */
    fraudTokenCreator: boolean;
    /** The address sends advertising memos, the usual sign of a spam sender. */
    spamMemos: boolean;
}
