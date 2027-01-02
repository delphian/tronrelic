/**
 * @file ICurationSinkChoices.ts
 *
 * What the review page needs to know about destinations before a curator
 * approves an item. An empty list alone is ambiguous: it can mean the type
 * never publishes anywhere, or that the item is already live and this approval
 * only updates it. The flag tells the two apart, so the page can say which.
 */

import type { ICurationEligibleSink } from './ICurationSink.js';

/** The destinations offered for one pending item, and why there may be none. */
export interface ICurationSinkChoices {
    /** The publish sinks the curator may pick; empty when there is nothing to pick. */
    sinks: ICurationEligibleSink[];

    /**
     * True when the type publishes to sinks but this item is already live, so
     * approving it updates the live version and sends it to no destination.
     */
    updatesLiveItem: boolean;
}
