/**
 * @fileoverview Barrel for the sanctions module's storage shape and collection names.
 */

export type { ISanctionsSettingsDocument } from './ISanctionsSettingsDocument.js';
export { SANCTIONS_COLLECTION_PREFIX, SETTINGS_COLLECTION } from './sanctions-collections.js';
export { ensureSanctionsIndexes } from './ensureSanctionsIndexes.js';
