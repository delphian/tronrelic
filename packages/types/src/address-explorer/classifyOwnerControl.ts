/**
 * @fileoverview Decide who controls a TRON account from its owner permission.
 *
 * The permission changes AI tool and the counterparty check both classify
 * an owner permission, one from stored chain data and one from a live
 * account read. Both must reach the same answer for the same permission, so
 * the rule lives here once.
 */

import type { AddressExplorerOwnerControl } from './AddressExplorerOwnerControl.js';

/**
 * The parts of an owner permission the classification reads.
 */
interface IOwnerPermissionShape {
    /** Keys that may sign, with weights as exact decimal text or numbers. */
    keys: ReadonlyArray<{ address: string | null; weight: string | number }>;
    /** Weight a set of signatures must reach. */
    threshold: string | number;
}

/**
 * Classify how an account's own key relates to its owner permission.
 *
 * Weights are compared as BigInt because TRON stores them as 64-bit
 * integers, which a JavaScript number cannot hold exactly. A weight or
 * threshold that is not an integer makes the result `unknown` rather than
 * throwing, since the input can come from an outside API.
 *
 * @param account - The account's own base58 address.
 * @param owner - The account's owner permission, or null when it could not be read.
 * @returns `owner-control-transferred` when the account's key is not listed,
 *          `self-controlled` when its weight alone meets the threshold,
 *          `shared-owner-control` when it needs co-signers, and `unknown`
 *          when the permission is missing or malformed.
 */
export function classifyOwnerControl(account: string, owner: IOwnerPermissionShape | null): AddressExplorerOwnerControl {
    let control: AddressExplorerOwnerControl = 'unknown';
    if (owner) {
        const own = owner.keys.find(key => key.address === account);
        if (!own) {
            control = 'owner-control-transferred';
        } else {
            try {
                control = BigInt(own.weight) >= BigInt(owner.threshold) ? 'self-controlled' : 'shared-owner-control';
            } catch {
                control = 'unknown';
            }
        }
    }
    return control;
}
