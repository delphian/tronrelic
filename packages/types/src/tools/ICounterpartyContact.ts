/**
 * @fileoverview One address the checked address traded with directly.
 *
 * The counts say which way funds moved and whether any transfer carried
 * real value, because a flagged address that sent dust to the checked one
 * says nothing about it, while one that paid it does.
 */

/**
 * A direct counterparty of the checked address, with transfer counts.
 */
export interface ICounterpartyContact {
    /** The counterparty's base58 address. */
    address: string;
    /** Transfers the checked address sent to this counterparty. */
    sent: number;
    /** Transfers the checked address received from this counterparty. */
    received: number;
    /** Transfers either way of at least 1 TRX or 1 USDT. */
    valueTransfers: number;
}
