/**
 * @fileoverview What the account signal found at the checked address.
 */

import type { CounterpartyAccountState } from './CounterpartyAccountState.js';

/**
 * The kind of account at the address and, when activated, how old it is.
 */
export interface ICounterpartyAccountDetail {
    /** Not activated, a contract, or an ordinary account. */
    state: CounterpartyAccountState;
    /** When the account was created, as an ISO 8601 time, when the chain reports it. */
    createdAt?: string;
    /** Whole days since the account was created, when `createdAt` is known. */
    ageDays?: number;
}
