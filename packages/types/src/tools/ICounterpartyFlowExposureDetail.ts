/**
 * @fileoverview What the flow exposure signal found.
 *
 * Before sending, the question is where the checked address passes funds on
 * to, so the trace runs forward. Before receiving, the question is where the
 * funds it would pay with came from, so the trace runs backward.
 */

import type { ICounterpartyFlowHit } from './ICounterpartyFlowHit.js';

/**
 * Flagged addresses found within two hops of the checked address.
 */
export interface ICounterpartyFlowExposureDetail {
    /** `forward` follows funds out of the address, `backward` follows them in. */
    trace: 'forward' | 'backward';
    /** Flagged addresses reached, nearest first. */
    flagged: ICounterpartyFlowHit[];
    /** How many distinct addresses the trace reached. */
    reached: number;
    /** How many hours of history the trace read. */
    windowHours: number;
    /**
     * False when a read limit stopped the trace early, so addresses past that
     * point were not checked. True still means the largest flows only: the
     * trace samples the biggest transfers at each address rather than
     * walking every path.
     */
    complete: boolean;
}
