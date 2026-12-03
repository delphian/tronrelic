/**
 * @fileoverview One counterparty chain read: succeeded, or failed with a reason.
 *
 * A union rather than a thrown error, so one failed read becomes one
 * not-checked signal while the other signals still report. The reasons are
 * the signal's own `CounterpartyNotCheckedReason`, which covers every reason
 * the address page reports plus the ones only this check can report.
 */

import type { ICounterpartyChainReadError } from './ICounterpartyChainReadError.js';
import type { ICounterpartyChainReadOk } from './ICounterpartyChainReadOk.js';

/**
 * A read carrying data of type `T`, or the reason it failed.
 */
export type CounterpartyChainRead<T> = ICounterpartyChainReadOk<T> | ICounterpartyChainReadError;
