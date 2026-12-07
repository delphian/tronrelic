/**
 * @fileoverview What renting the burned energy would have cost.
 *
 * Core holds no rental prices. The quote comes from whichever component
 * answers the `http.energyRentalQuotes` hook, and this pairs the cheapest one
 * with what the wallet burned.
 */

import type { IEnergyRentalQuote } from '../hooks/IEnergyRentalQuote.js';

/**
 * The cheapest rental quote for the burned energy, compared with the burn.
 */
export interface IFeesPaidRental {
    /** The cheapest quote any contributor gave. */
    quote: IEnergyRentalQuote;
    /** TRX burned on energy minus the quote's total. Zero or negative when renting would not have been cheaper. */
    savingsTrx: number;
    /** The saving as a percentage of the TRX burned on energy. */
    savingsPercent: number;
}
