/**
 * @fileoverview One change to an address's tags, as the ledger records it.
 */

import type { IAddressTagManualExpiry } from './IAddressTagManualExpiry.js';

/**
 * What happened to one tag on one address.
 *
 * The tag collection keeps only the current state: a rename overwrites the old
 * text, and an expired or deleted hand-added tag is removed. The ledger keeps
 * this record of every change, so what an address was once identified as can
 * still be read after the tag itself is gone.
 */
export interface IAddressTagRecordedChange {
    /**
     * `added` — the claim began, or began again after it was withdrawn;
     * `removed` — a person deleted it or its source withdrew it;
     * `renamed` — a person changed the tag's text from `previousTag` to `tag`;
     * `expired` — its expiry passed with no newer evidence;
     * `expiry-changed` — a hand-added tag's expiry was set, renewed, or lifted.
     */
    kind: 'added' | 'removed' | 'renamed' | 'expired' | 'expiry-changed';
    /** The tag that changed; for a rename, the new text. */
    tag: string;
    /** The text before a rename. */
    previousTag?: string;
    /**
     * Whose claim changed: `manual` for a tag added by hand, or a machine
     * source's id. One tag can carry several claims at once.
     */
    claim: string;
    /**
     * For a claim that ended, whether the tag was still on the address
     * afterwards because another claim asserts it. For a rename this describes
     * `previousTag`.
     */
    stillLive?: boolean;
    /** The claim's expiry after the change; null or absent when it never expires. */
    expiry?: IAddressTagManualExpiry | null;
    /** The expiry an `expiry-changed` entry replaced; null when there was none. */
    previousExpiry?: IAddressTagManualExpiry | null;
}
