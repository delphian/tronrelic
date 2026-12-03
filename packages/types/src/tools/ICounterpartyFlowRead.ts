/**
 * @fileoverview The addresses a fund trace reached, as read from chain data.
 */

import type { ICounterpartyFlowNode } from './ICounterpartyFlowNode.js';

/**
 * Every address within the traced hops, across the traced assets.
 */
export interface ICounterpartyFlowRead {
    /** Addresses reached, nearest first; an address reached by both assets appears once, at its nearest hop. */
    nodes: ICounterpartyFlowNode[];
    /** How many hours of history the trace read. */
    windowHours: number;
    /**
     * False when a read limit stopped either trace before its last hop. The
     * nodes found so far are still real, but an empty result then does not
     * mean the funds never reached a flagged address.
     */
    complete: boolean;
}
