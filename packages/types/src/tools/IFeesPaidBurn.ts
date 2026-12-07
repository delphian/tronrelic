/**
 * @fileoverview What one wallet paid in fees for its contract calls.
 *
 * The figures cover smart contract calls the wallet signed, which includes
 * every TRC-20 transfer such as USDT. They come from the receipts of those
 * calls in the stored chain data.
 */

/**
 * One wallet's fee figures over the span a check covered.
 */
export interface IFeesPaidBurn {
    /** Contract calls the wallet signed. */
    transactions: number;
    /** How many of them burned TRX to pay for energy. */
    burningTransactions: number;
    /** TRX burned to pay for energy. */
    energyFeeTrx: number;
    /** Energy paid for by burning TRX. */
    burnedEnergy: number;
    /** Energy the wallet already had, its own or delegated to it, and spent on the calls. */
    coveredEnergy: number;
    /** TRX burned to pay for bandwidth on the same calls. */
    bandwidthFeeTrx: number;
}
