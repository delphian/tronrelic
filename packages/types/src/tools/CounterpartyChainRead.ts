/**
 * @fileoverview One counterparty chain read: succeeded, or failed with a reason.
 *
 * A union rather than a thrown error, so one failed read becomes one
 * not-checked signal while the other signals still report. The failure
 * reasons are the address explorer's, because both read the same chain data
 * through the same managed ClickHouse limits.
 */

import type { IAddressExplorerSectionError } from '../address-explorer/IAddressExplorerSectionError.js';
import type { ICounterpartyChainReadOk } from './ICounterpartyChainReadOk.js';

/**
 * A read carrying data of type `T`, or the reason it failed.
 */
export type CounterpartyChainRead<T> = ICounterpartyChainReadOk<T> | IAddressExplorerSectionError;
