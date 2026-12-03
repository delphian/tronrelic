/**
 * @fileoverview One address the checked address traded with directly.
 *
 * The counts say which way funds moved and which direction carried real
 * value, because a flagged address that sent dust to the checked one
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
    /**
     * Transfers sent of at least 1 TRX or 1 USDT. Kept apart from the received
     * count so a value payment out and a dust reply back cannot add up to
     * "received value".
     */
    valueSent: number;
    /** Transfers received of at least 1 TRX or 1 USDT. */
    valueReceived: number;
}
