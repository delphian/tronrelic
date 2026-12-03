/**
 * @fileoverview What the risk tags signal found on the checked address.
 */

import type { IAddressTagSeverityEntry } from '../address-tags/IAddressTagSeverityEntry.js';

/**
 * The warning tags on the checked address, from the shared severity list.
 */
export interface ICounterpartyRiskTagsDetail {
    /** Every warning tag on the address, empty when it carries none. */
    warnings: IAddressTagSeverityEntry[];
}
