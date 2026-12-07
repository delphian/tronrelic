/**
 * @fileoverview A wallet's fee figures as the chain reader returns them.
 *
 * The reader sums only the wallet's newest calls, up to a limit, so it also
 * reports how many calls the span held and how far back the summed ones
 * reach. The check uses both to say when an answer covers less than the whole
 * span.
 */

import type { IFeesPaidBurn } from './IFeesPaidBurn.js';

/**
 * The public fee figures plus what the check needs to judge their reach.
 */
export interface IFeesPaidChainBurn extends IFeesPaidBurn {
    /** Every contract call the wallet signed in the span, including those past the limit. */
    callsInWindow: number;
    /** ISO 8601 time of the oldest call that was summed, or null when none was. */
    oldestCallAt: string | null;
}
