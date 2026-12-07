/**
 * @fileoverview Turning a TronGrid account record into the fees paid check's account figures.
 *
 * The check shows a wallet's energy supply beside what it burned, so a
 * visitor can see why it burned: no stake, or stake delegated to someone
 * else. Facts about the account record:
 *
 * - `frozenV2` holds the stake the account still uses itself, one entry per resource.
 * - Stake delegated out is recorded only under `account_resource`, and so is
 *   stake other accounts delegate in.
 * - All amounts are in SUN, one millionth of a TRX.
 */

import type { IFeesPaidAccount, ITronGridAccountResponse } from '@/types';

/** SUN in one TRX. */
const SUN_PER_TRX = 1_000_000;

/**
 * Tell a real account record from the empty object TronGrid returns for an
 * address that was never activated.
 *
 * @param account - The record, or null when the lookup failed.
 * @returns True when the record describes an activated account.
 */
export function accountExists(account: ITronGridAccountResponse | null | undefined): boolean {
    return Boolean(account && (account.address || account.create_time || typeof account.balance === 'number'));
}

/**
 * Build the account figures the check returns.
 *
 * Daily energy counts only the stake the wallet can spend itself: what it
 * kept plus what others delegate to it. Stake it delegated out earns energy
 * for the receiver, so it is reported as staked but adds nothing here.
 *
 * @param account - An activated account's record.
 * @param energyFromTrx - Converts staked TRX to energy a day at the network's current ratio.
 * @returns The balance, the stake, the delegation received, and the energy a day.
 */
export function buildFeesPaidAccount(account: ITronGridAccountResponse, energyFromTrx: (trx: number) => number): IFeesPaidAccount {
    const keptSun = (account.frozenV2 ?? [])
        .filter(entry => entry.type === 'ENERGY')
        .reduce((sum, entry) => sum + (entry.amount ?? 0), 0);
    const delegatedOutSun = account.account_resource?.delegated_frozenV2_balance_for_energy ?? 0;
    const delegatedInSun = account.account_resource?.acquired_delegated_frozenV2_balance_for_energy ?? 0;
    const usableTrx = (keptSun + delegatedInSun) / SUN_PER_TRX;
    return {
        balanceTrx: (account.balance ?? 0) / SUN_PER_TRX,
        stakedForEnergyTrx: (keptSun + delegatedOutSun) / SUN_PER_TRX,
        delegatedInTrx: delegatedInSun / SUN_PER_TRX,
        dailyEnergy: usableTrx > 0 ? Math.round(energyFromTrx(usableTrx)) : 0
    };
}
