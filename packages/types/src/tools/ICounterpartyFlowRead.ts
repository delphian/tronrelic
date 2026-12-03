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
     *
     * True does not mean every path was walked. The trace always follows only
     * the largest branches out of each address and expands only the largest
     * addresses at each hop, so a flagged address on a smaller branch is
     * outside the search either way. Reading that sampling as incomplete
     * would mark almost every active address not checked and throw away the
     * hits the trace does find, so completeness here covers read limits only.
     */
    complete: boolean;
}
