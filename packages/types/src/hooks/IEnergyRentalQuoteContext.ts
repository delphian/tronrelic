/**
 * @fileoverview Input of the `http.energyRentalQuotes` waterfall hook.
 *
 * Core's fees paid tool knows how much energy a wallet paid for by burning
 * TRX, but it holds no rental prices. Those belong to whichever component
 * tracks energy rental providers, so core asks through this hook what renting
 * that energy would have cost and compares the answer with the burn.
 *
 * @see {@link ../../../../docs/system/system-hooks.md} for the hook contract.
 * @module types/hooks/IEnergyRentalQuoteContext
 */

/**
 * The energy a contributor is asked to price.
 */
export interface IEnergyRentalQuoteContext {
    /** Energy to cover in total over the period. Always a positive whole number. */
    energy: number;

    /**
     * Days the energy was used over. A contributor spreads the energy across
     * them, because that is when the wallet needed it. Always at least 1.
     */
    periodDays: number;
}
