/**
 * @fileoverview What the direct exposure signal found.
 */

import type { ICounterpartyFlaggedContact } from './ICounterpartyFlaggedContact.js';

/**
 * The flagged addresses the checked address traded with directly, and how
 * much of its history was examined to find them.
 */
export interface ICounterpartyDirectExposureDetail {
    /** Flagged direct counterparties, busiest first. */
    flagged: ICounterpartyFlaggedContact[];
    /** How many counterparties were checked against the tag list. */
    checked: number;
    /** How many distinct counterparties the address had in the window. */
    total: number;
    /** How many days of history were read. */
    windowDays: number;
}
