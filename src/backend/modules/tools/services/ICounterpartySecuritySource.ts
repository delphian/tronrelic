/**
 * @fileoverview Where the counterparty check asks an outside explorer for its risk flags.
 *
 * TronScan is the source today. The interface keeps the check from depending
 * on the providers module's concrete client, and lets tests answer each
 * outcome directly.
 */

import type { TronScanAccountSecurityResult } from '../../providers/index.js';

/**
 * An outside explorer's view of one account, and whether it can be asked at all.
 */
export interface ICounterpartySecuritySource {
    /**
     * Ask for the account's flags.
     *
     * @param address - The base58 address.
     * @returns The flags, or which operator setting stopped the lookup.
     * @throws When the explorer could not be reached.
     */
    getAccountSecurity(address: string): Promise<TronScanAccountSecurityResult>;
    /**
     * Report whether the vendor is switched on and has a key, so the admin
     * page can say why the lookup is not running.
     *
     * @returns The two vendor settings the lookup depends on.
     */
    getStatus(): Promise<{ vendorEnabled: boolean; keyConfigured: boolean }>;
}
