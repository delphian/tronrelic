/**
 * @fileoverview The checked address's direct counterparties, as read from
 * chain data.
 */

import type { ICounterpartyContact } from './ICounterpartyContact.js';

/**
 * The busiest direct counterparties, with how much of the history they cover.
 */
export interface ICounterpartyContactsRead {
    /** Counterparties, busiest first, capped at the reader's limit. */
    contacts: ICounterpartyContact[];
    /** How many distinct counterparties the address had in the window. */
    total: number;
    /** How many days of history were read; shorter than asked when the address was too busy. */
    windowDays: number;
}
