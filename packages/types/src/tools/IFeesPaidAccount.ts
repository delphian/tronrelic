/**
 * @fileoverview A wallet's balance and energy supply at the time of a check.
 *
 * The burn figures describe the past. This snapshot says whether the wallet's
 * next contract call will burn TRX too, which is what a visitor acts on.
 */

/**
 * The wallet's state now, read from the network in one request.
 */
export interface IFeesPaidAccount {
    /** Spendable TRX balance. */
    balanceTrx: number;
    /** TRX the wallet has staked for energy, whether it keeps the energy or delegates it out. */
    stakedForEnergyTrx: number;
    /** TRX worth of energy other wallets delegate to this one. */
    delegatedInTrx: number;
    /** Energy a day the wallet can spend itself, from its kept stake and what it receives. */
    dailyEnergy: number;
}
