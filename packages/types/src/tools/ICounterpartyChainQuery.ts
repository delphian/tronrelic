/**
 * @fileoverview The input every counterparty chain read takes.
 */

/**
 * Which address to read, and whose hourly quota pays for it.
 */
export interface ICounterpartyChainQuery {
    /** The checked address, base58. */
    address: string;
    /** The signed-in visitor's user id, so each visitor's reads count against their own quota. */
    quotaKey: string;
}
