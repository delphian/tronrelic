/**
 * @fileoverview Index creation for the sanctions module's collection.
 *
 * The unique index is what makes the settings upsert safe: two first saves
 * land on one document. Mongo treats a repeated `createIndex` as a no-op, so
 * the module calls this on every boot.
 */

import type { IDatabaseService } from '@/types';
import { SETTINGS_COLLECTION } from './sanctions-collections.js';

/**
 * Create every index the sanctions module relies on.
 *
 * @param database - Core database service the module was given at init.
 */
export async function ensureSanctionsIndexes(database: IDatabaseService): Promise<void> {
    await database.createIndex(SETTINGS_COLLECTION, { key: 1 }, { unique: true });
}
