/**
 * One current Stake 2.0 delegation between two accounts.
 *
 * Mirrors java-tron's `DelegatedResource` message as `getdelegatedresourcev2`
 * returns it. A locked delegation is stored apart from an unlocked one, so one
 * pair of accounts can have two of these, one with a lock time and one
 * without. The amounts are the staked TRX the delegation lends, not the energy
 * or bandwidth it yields, which depends on the network totals.
 */
export interface INodeDelegation {
    /** Base58 address of the account lending its stake. */
    from: string;
    /** Base58 address of the account receiving the resources. */
    to: string;
    /** TRX delegated for energy, in sun. */
    energySun: number;
    /** TRX delegated for bandwidth, in sun. */
    bandwidthSun: number;
    /** When the energy part's lock ends; absent when it was never locked, and in the past once the lock has run out. */
    energyLockedUntil?: Date;
    /** When the bandwidth part's lock ends; absent when it was never locked, and in the past once the lock has run out. */
    bandwidthLockedUntil?: Date;
}
