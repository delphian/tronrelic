/**
 * @fileoverview Operator settings for the counterparty check.
 *
 * The TronScan signal sends every checked address to TronScan and spends
 * the deployment's TronScan request allowance, so an administrator can turn
 * it off from `/system/tools` without turning off the TronScan vendor for
 * everything else that uses it.
 */

/**
 * Settings edited on the counterparty check tab of `/system/tools`.
 */
export interface ICounterpartyCheckSettings {
    /** Whether signed-in checks ask TronScan for its security flags. */
    tronScanEnabled: boolean;
}
