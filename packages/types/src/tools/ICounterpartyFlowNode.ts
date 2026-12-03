/**
 * @fileoverview One address reached by tracing funds from the checked address.
 */

import type { CounterpartyFlowAsset } from './CounterpartyFlowAsset.js';

/**
 * An address funds reached, or came from, within the traced hops.
 */
export interface ICounterpartyFlowNode {
    /** The address's base58 form. */
    address: string;
    /** How many transfers away from the checked address it sits, starting at 1. */
    hops: number;
    /** The asset traced along the path that reached it. */
    asset: CounterpartyFlowAsset;
}
