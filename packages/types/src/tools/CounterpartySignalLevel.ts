/**
 * @fileoverview How serious one counterparty check finding is.
 *
 * Three graded levels and one for a check that did not run. A check that did
 * not run is kept apart from a clear result, so a visitor never reads
 * "nothing found" when the truth is "nothing looked".
 */

/**
 * - `stop`: do not transact; the finding alone is reason enough.
 * - `check`: something unusual the visitor should understand before going on.
 * - `clear`: the check ran and found nothing of concern.
 * - `not-checked`: the check did not run; the signal says why.
 */
export type CounterpartySignalLevel = 'stop' | 'check' | 'clear' | 'not-checked';
