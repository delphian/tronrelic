/**
 * @fileoverview What the permission changes signal found.
 *
 * A recent change of keys is how a takeover looks from the outside, and it
 * also happens when an owner sets up multisig. The check reports that it
 * happened and leaves the reading to the control signal and the visitor.
 */

import type { AddressExplorerOwnerControl } from '../address-explorer/AddressExplorerOwnerControl.js';

/**
 * The checked account's permission updates within the stored chain data.
 */
export interface ICounterpartyPermissionChangesDetail {
    /** How many permission updates the account made in the window. */
    updates: number;
    /** When the newest update happened, as an ISO 8601 time, or null when none. */
    lastChangeAt: string | null;
    /** Who controlled the account after the newest update, or null when none. */
    lastOwnerControl: AddressExplorerOwnerControl | null;
    /** How many days of history were read. */
    windowDays: number;
}
