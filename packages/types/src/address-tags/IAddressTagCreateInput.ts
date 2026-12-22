/**
 * @fileoverview What a caller supplies to add one tag by hand.
 */

import type { IAddressTagPair } from './IAddressTagService.js';

/**
 * One tag to add, with an optional expiry. A plain `(address, tag)` pair is a
 * valid input, so a caller with no interest in expiry passes nothing extra.
 */
export interface IAddressTagCreateInput extends IAddressTagPair {
    /**
     * How long the tag lasts after `observedAt`, a whole number of days from 1
     * to `ADDRESS_TAG_MAX_EXPIRY_DAYS`. Null makes the tag permanent, removing
     * any expiry it has. Left out, a new tag is permanent and a tag that is
     * already there keeps the expiry it has, so repeating a create never
     * changes it by accident.
     */
    expiresAfterDays?: number | null;
    /**
     * When the evidence behind the tag was seen, which the lifetime is counted
     * from. Defaults to now. Accepted only together with a number of days.
     */
    observedAt?: Date;
}
