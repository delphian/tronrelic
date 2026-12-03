/**
 * @fileoverview Stores the counterparty check's operator settings.
 *
 * The settings are one small document, so they live in the shared key-value
 * collection under `tools.counterpartyCheck.settings` rather than a
 * collection of their own. They are read on every check, so a change made on
 * `/system/tools` applies to the next check without a restart.
 */

import type { ICounterpartyCheckSettings, IDatabaseService } from '@/types';

/** Key-value key the settings are stored under. */
export const COUNTERPARTY_CHECK_SETTINGS_KEY = 'tools.counterpartyCheck.settings';

/** What a deployment starts with: TronScan asked whenever its vendor allows it. */
export const DEFAULT_COUNTERPARTY_CHECK_SETTINGS: ICounterpartyCheckSettings = { tronScanEnabled: true };

/**
 * Reads and writes the counterparty check settings.
 */
export class CounterpartyCheckSettingsStore {
    /**
     * @param database - The core database, whose key-value collection holds the settings.
     */
    constructor(private readonly database: IDatabaseService) {}

    /**
     * Read the settings, filling any field never saved from the defaults.
     *
     * @returns The settings the next check runs with.
     */
    async get(): Promise<ICounterpartyCheckSettings> {
        const stored = await this.database.get<Partial<ICounterpartyCheckSettings>>(COUNTERPARTY_CHECK_SETTINGS_KEY);
        return {
            tronScanEnabled: typeof stored?.tronScanEnabled === 'boolean'
                ? stored.tronScanEnabled
                : DEFAULT_COUNTERPARTY_CHECK_SETTINGS.tronScanEnabled
        };
    }

    /**
     * Save a change to the settings. The caller has already validated it.
     *
     * @param patch - The fields to change; fields left out keep their value.
     * @returns The settings as saved.
     */
    async update(patch: Partial<ICounterpartyCheckSettings>): Promise<ICounterpartyCheckSettings> {
        const merged: ICounterpartyCheckSettings = { ...(await this.get()), ...patch };
        await this.database.set(COUNTERPARTY_CHECK_SETTINGS_KEY, merged);
        return merged;
    }
}
