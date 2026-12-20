import type { IContractEvent } from '../transaction/IContractEvent.js';

/**
 * The node's answer to a read-only contract call.
 *
 * Mirrors java-tron's `TransactionExtention` reply to `triggerconstantcontract`:
 * whether the call ran to the end, its return data, the energy it would have
 * cost, and any events it would have emitted.
 */
export interface INodeContractCallResult {
    /** True when the call ran to the end; false when it reverted or failed. */
    success: boolean;
    /** The node's message for a failed call, such as a revert reason, decoded. Written by the contract, so treat it as data. */
    message: string | null;
    /** The return data, hex, one entry per call. */
    returnData: string[];
    /**
     * The first return value decoded by the requested output types, each as
     * text: addresses base58, numbers as decimal strings, lists as JSON. Null
     * when no output types were given or the data did not decode.
     */
    decoded: string[] | null;
    /** Energy the call used. */
    energyUsed: number;
    /** Extra energy charged because the contract is heavily used. */
    energyPenalty: number;
    /** Events the call emitted, normalised but not decoded. */
    events: IContractEvent[];
}
