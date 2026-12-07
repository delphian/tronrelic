/**
 * @fileoverview One fees paid chain read: succeeded, or failed with a reason.
 *
 * A union rather than a thrown error, so the check can tell a caller who used
 * up their hourly allowance apart from chain data being unavailable, and
 * answer each with its own message. The reasons are the address page's, since
 * both read the same chain data under the same kinds of limit.
 */

import type { AddressExplorerErrorReason } from '../address-explorer/AddressExplorerErrorReason.js';

/**
 * A read carrying data of type `T`, or the reason it failed.
 */
export type FeesPaidChainRead<T> =
    | { status: 'ok'; data: T }
    | { status: 'error'; reason: AddressExplorerErrorReason };
