/**
 * @fileoverview The input of the fees paid check's burn read.
 */

/**
 * Which wallet to read, over which span, and whose hourly quota pays for it.
 */
export interface IFeesPaidBurnQuery {
    /** The wallet, base58. */
    address: string;
    /** Start of the span, inclusive. */
    since: Date;
    /**
     * End of the span, inclusive. The read is bounded here because contract
     * calls are stored for blocks whose receipts were never fetched, and
     * reading past the span would count calls that have no receipt.
     */
    until: Date;
    /** The most calls summed, newest first. */
    limit: number;
    /** The id the read is charged to: a signed-in visitor's user id, or an anonymous caller's hashed network. */
    quotaKey: string;
}
