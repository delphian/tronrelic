/**
 * @fileoverview A counterparty chain read that produced no usable data.
 *
 * The reason is the same union the signal reports, because the check has
 * causes the address page has none for, such as stored chain data that does
 * not cover the period a signal needs.
 */

import type { CounterpartyNotCheckedReason } from './CounterpartyNotCheckedReason.js';

/**
 * A read that failed, carrying the reason the signal reports.
 */
export interface ICounterpartyChainReadError {
    /** Marks the failed variant. */
    status: 'error';
    /** Why the read produced no usable data. */
    reason: CounterpartyNotCheckedReason;
}
