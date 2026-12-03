/**
 * @fileoverview The frame every counterparty check signal shares.
 *
 * Each signal pairs its id with a detail shape of its own. Typing the pair
 * together lets a component narrow on `id` and read the right detail without
 * a cast.
 */

import type { CounterpartyNotCheckedReason } from './CounterpartyNotCheckedReason.js';
import type { CounterpartySignalLevel } from './CounterpartySignalLevel.js';

/**
 * One signal of the counterparty check.
 *
 * @typeParam TId - The signal's id.
 * @typeParam TDetail - What the signal found, present whenever it ran.
 */
export interface ICounterpartySignalOf<TId extends string, TDetail> {
    /** Which check this is. */
    id: TId;
    /** How serious the finding is, or `not-checked` when the check did not run. */
    level: CounterpartySignalLevel;
    /** Why the check did not run; set only when `level` is `not-checked`. */
    notCheckedReason?: CounterpartyNotCheckedReason;
    /** What the check found; absent when it did not run. */
    detail?: TDetail;
}
