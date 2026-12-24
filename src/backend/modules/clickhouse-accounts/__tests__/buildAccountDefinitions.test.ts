/// <reference types="vitest" />

/**
 * @fileoverview Pins the rules every managed ClickHouse account must keep.
 *
 * The accounts are declared in code so that a change to who can read what
 * goes through review. These tests fail a declaration that would make that
 * review meaningless: a starting limit above the ceiling an admin is held to,
 * two accounts sharing one ClickHouse user, or a managed account that can
 * read outside the chain data.
 */

import { describe, it, expect } from 'vitest';
import {
    buildAccountDefinitions,
    DEFAULT_ACCOUNT_ID,
    FLASH_RENTAL_WATCHER_ACCOUNT_ID,
    TRON_VILLAGE_ACCOUNT_ID
} from '../services/buildAccountDefinitions.js';

const definitions = buildAccountDefinitions('default');
const managed = definitions.filter(definition => definition.id !== DEFAULT_ACCOUNT_ID);

describe('buildAccountDefinitions', () => {
    it('gives every account its own id and its own ClickHouse user', () => {
        expect(new Set(definitions.map(definition => definition.id)).size).toBe(definitions.length);
        expect(new Set(definitions.map(definition => definition.clickhouseUser)).size).toBe(definitions.length);
    });

    it('starts every managed account at or below each of its ceilings', () => {
        for (const definition of managed) {
            const { defaultLimits, ceilings } = definition.policy!;
            for (const [limit, value] of Object.entries(defaultLimits)) {
                expect(value, `${definition.id}.${limit}`).toBeLessThanOrEqual(ceilings[limit as keyof typeof ceilings]);
            }
        }
    });

    it('lets every managed account read the chain data and nothing else', () => {
        for (const definition of managed) {
            expect(definition.policy!.grants, definition.id).toEqual(['tron.*']);
        }
    });

    it('declares the flash rental watcher as a managed account with room for its queries', () => {
        const watcher = definitions.find(definition => definition.id === FLASH_RENTAL_WATCHER_ACCOUNT_ID);
        const limits = watcher?.policy?.defaultLimits;

        expect(watcher?.clickhouseUser).toBe('tronrelic_flash_rental_watcher');
        // Measured on 2026-12-17: the larger query, for USDT, read 28.8 million
        // rows and 3.49 GiB, and the TRX query used the most memory, 1.14 GiB.
        expect(limits?.maxMemoryBytes).toBeGreaterThanOrEqual(2_000_000_000);
        expect(limits?.maxRowsToRead).toBeGreaterThanOrEqual(50_000_000);
        expect(limits?.maxBytesToRead).toBeGreaterThanOrEqual(7_500_000_000);
        // Both queries six times an hour read about 290 million rows.
        expect(limits?.hourlyReadRows).toBeGreaterThanOrEqual(600_000_000);
    });

    it('declares the Tron Village account under the id the plugin asks for, with room for its backfill', () => {
        const village = definitions.find(definition => definition.id === TRON_VILLAGE_ACCOUNT_ID);
        const limits = village?.policy?.defaultLimits;

        // The plugin cannot import the constant, so the text itself is the contract.
        expect(TRON_VILLAGE_ACCOUNT_ID).toBe('tron-village');
        expect(village?.clickhouseUser).toBe('tronrelic_tron_village');
        // Ten hours of blocks a minute at two queries each, plus the newest blocks.
        expect(limits?.hourlyQueries).toBeGreaterThanOrEqual(1_500);
        // One hour of blocks returns a row per block and kind, 11 kinds at most.
        expect(limits?.maxResultRows).toBeGreaterThanOrEqual(1_200 * 11);
    });
});
