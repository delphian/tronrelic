/**
 * @fileoverview The answer the counterparty check returns for one address.
 */

import type { CounterpartyDirection } from './CounterpartyDirection.js';
import type { CounterpartySignal } from './CounterpartySignal.js';
import type { CounterpartySignalLevel } from './CounterpartySignalLevel.js';

/**
 * Every signal for one address, ordered for the chosen direction, with the
 * overall verdict.
 */
export interface ICounterpartyCheckResult {
    /** The checked address, base58. */
    address: string;
    /** The direction the visitor chose, which graded and ordered the signals. */
    direction: CounterpartyDirection;
    /** When the check ran, as an ISO 8601 time. */
    checkedAt: string;
    /**
     * The worst level among the signals that ran. `not-checked` only when no
     * signal ran at all, so the page never shows "clear" for an empty check.
     */
    verdict: CounterpartySignalLevel;
    /** Every signal, most relevant to the direction first. */
    signals: CounterpartySignal[];
    /** Whether the visitor was signed in, which decides if the chain checks ran. */
    signedIn: boolean;
    /** How many days of chain data the deployment stores, the reach of the chain checks. */
    chainRetentionDays: number;
}
