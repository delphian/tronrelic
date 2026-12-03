/**
 * @fileoverview A traced address that carries a warning tag.
 */

import type { IAddressTagSeverityEntry } from '../address-tags/IAddressTagSeverityEntry.js';
import type { ICounterpartyFlowNode } from './ICounterpartyFlowNode.js';

/**
 * An address within the traced hops that is sanctioned or frozen.
 */
export interface ICounterpartyFlowHit extends ICounterpartyFlowNode {
    /** The warning tags on the address. */
    warnings: IAddressTagSeverityEntry[];
}
