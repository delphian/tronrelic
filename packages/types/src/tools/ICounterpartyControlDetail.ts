/**
 * @fileoverview Who controls the checked account, read from its current
 * owner permission.
 *
 * The common TRON takeover scam replaces an account's own key with the
 * scammer's, so funds sent to the account afterwards land under someone
 * else's control. Exchanges and multisig wallets set the same thing up on
 * purpose, so the keys are shown alongside the classification.
 */

import type { AddressExplorerOwnerControl } from '../address-explorer/AddressExplorerOwnerControl.js';
import type { IAddressExplorerPermissionKey } from '../address-explorer/IAddressExplorerPermissionKey.js';

/**
 * The account's current owner permission and what it means for control.
 */
export interface ICounterpartyControlDetail {
    /** How the account's own key relates to its owner permission. */
    ownerControl: AddressExplorerOwnerControl;
    /** The total weight a set of signatures must reach, as exact decimal text. */
    threshold: string;
    /** The keys that may sign for the owner permission. */
    keys: IAddressExplorerPermissionKey[];
}
