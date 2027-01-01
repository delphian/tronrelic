/**
 * @fileoverview One day of network-wide staking, as the chain parameters
 * service returns it and `GET /api/chain-parameters/staking-history` serves it.
 */

/**
 * How much TRX the whole network had staked at the end of one UTC day, and how
 * much of each resource one staked TRX gave then.
 *
 * Every figure comes from the same snapshot, the last one stored that day, so
 * the staked amounts and the ratios always agree with each other. For the
 * current day that is the newest snapshot, so the last point of a history is
 * also the current reading.
 */
export interface IStakingHistoryPoint {
    /** The UTC day, as `YYYY-MM-DD`. */
    day: string;

    /** TRX staked for energy across the network, in whole TRX rather than SUN. */
    stakedForEnergyTrx: number;

    /** TRX staked for bandwidth across the network, in whole TRX rather than SUN. */
    stakedForBandwidthTrx: number;

    /** Energy one TRX staked for energy gives each day. Falls as more TRX is staked, because the network's daily energy is fixed. */
    energyPerTrx: number;

    /** Bandwidth one TRX staked for bandwidth gives each day. Falls as more TRX is staked, for the same reason. */
    bandwidthPerTrx: number;
}
