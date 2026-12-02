/**
 * @fileoverview Physical MongoDB collection names owned by the sanctions module.
 *
 * Every name carries the `module_sanctions_` prefix, which is the string the
 * Database tab on `/system/sanctions` scopes its browser to. Keeping the names
 * in one place means the service, the tests, and that prefix cannot drift apart.
 */

/** Prefix shared by every collection this module owns. */
export const SANCTIONS_COLLECTION_PREFIX = 'module_sanctions_';

/** The module's settings, one document keyed `settings`. */
export const SETTINGS_COLLECTION = `${SANCTIONS_COLLECTION_PREFIX}settings`;
