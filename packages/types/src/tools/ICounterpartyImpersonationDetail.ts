/**
 * @fileoverview What the impersonation signal found.
 */

import type { ICounterpartyLookalike } from './ICounterpartyLookalike.js';

/**
 * Lookalike matches among the checked address's busiest contacts.
 */
export interface ICounterpartyImpersonationDetail {
    /** Each contact that also traded with a lookalike, and the reading of it. */
    matches: ICounterpartyLookalike[];
    /** How many contacts were searched for lookalikes. */
    checked: number;
}
