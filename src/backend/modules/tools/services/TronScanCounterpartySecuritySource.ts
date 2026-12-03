/**
 * @fileoverview The counterparty check's security source over the providers module's TronScan vendor.
 *
 * - TronScan's account security endpoint refuses calls without an API key.
 * - The vendor's on/off switch and key are edited on `/system/system` →
 *   Configuration; this source reads them on every call, so a change applies
 *   without a restart.
 */

import type { ITronScanProviderConfig, TronScanAccountSecurityResult } from '../../providers/index.js';
import type { ICounterpartySecuritySource } from './ICounterpartySecuritySource.js';

/** The TronScan client call this source makes, so a test can supply it. */
export interface ITronScanSecurityClient {
    /**
     * @param address - The base58 address.
     * @returns The flags, or which vendor setting stopped the lookup.
     */
    getAccountSecurity(address: string): Promise<TronScanAccountSecurityResult>;
}

/** The vendor configuration read this source needs, so a test can supply it. */
export interface ITronScanConfigReader {
    /** @returns The saved TronScan vendor configuration. */
    getTronScanConfig(): Promise<ITronScanProviderConfig>;
}

/**
 * Asks TronScan for an account's risk flags.
 */
export class TronScanCounterpartySecuritySource implements ICounterpartySecuritySource {
    /**
     * @param client - The providers module's TronScan client.
     * @param config - The providers module's configuration service, read for the admin status.
     */
    constructor(
        private readonly client: ITronScanSecurityClient,
        private readonly config: ITronScanConfigReader
    ) {}

    /**
     * Ask TronScan for the flags; the client decides whether the vendor settings allow the call.
     *
     * @param address - The base58 address.
     * @returns The flags, or which vendor setting stopped the lookup.
     * @throws When TronScan could not be reached.
     */
    async getAccountSecurity(address: string): Promise<TronScanAccountSecurityResult> {
        return this.client.getAccountSecurity(address);
    }

    /**
     * Report the vendor's switch and whether a key is saved, never the key itself.
     *
     * @returns Whether the vendor is on and has a key.
     */
    async getStatus(): Promise<{ vendorEnabled: boolean; keyConfigured: boolean }> {
        const config = await this.config.getTronScanConfig();
        return { vendorEnabled: config.enabled, keyConfigured: Boolean(config.apiKey) };
    }
}
