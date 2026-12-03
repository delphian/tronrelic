/**
 * @fileoverview A direct counterparty that carries a warning tag.
 */

import type { IAddressTagSeverityEntry } from '../address-tags/IAddressTagSeverityEntry.js';
import type { ICounterpartyContact } from './ICounterpartyContact.js';

/**
 * A direct counterparty of the checked address that is sanctioned or frozen.
 */
export interface ICounterpartyFlaggedContact extends ICounterpartyContact {
    /** The warning tags on the counterparty. */
    warnings: IAddressTagSeverityEntry[];
}
