/**
 * @fileoverview What the counterparty check admin tab shows.
 *
 * The TronScan signal runs only when this tool's switch, the TronScan vendor
 * switch, and the TronScan API key are all in place. The last two are set on
 * `/system/system`, so the tab reports them too, letting an operator see why
 * the signal is not running without visiting another page.
 */

import type { ICounterpartyCheckSettings } from './ICounterpartyCheckSettings.js';

/**
 * The tool's own settings and the state of the TronScan vendor it depends on.
 */
export interface ICounterpartyCheckAdminStatus {
    /** The settings this tool owns. */
    settings: ICounterpartyCheckSettings;
    /** Whether the TronScan vendor is switched on in the providers configuration. */
    tronScanVendorEnabled: boolean;
    /** Whether a TronScan API key is saved. The key itself is never sent. */
    tronScanKeyConfigured: boolean;
}
