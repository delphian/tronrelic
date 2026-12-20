/**
 * One entry of a TRON contract's ABI, as the node stores it.
 *
 * Mirrors java-tron's `SmartContract.ABI.Entry` message: a function, event,
 * constructor, fallback, receive, or error the contract declares. The names
 * are written by whoever deployed the contract, so treat them as data.
 */
export interface IContractAbiEntry {
    /** `Function`, `Event`, `Constructor`, `Fallback`, `Receive`, or `Error`. */
    type: string;
    /** The entry's name; absent for a constructor, fallback, or receive. */
    name?: string;
    /** `Pure`, `View`, `Nonpayable`, or `Payable`, when declared. */
    stateMutability?: string;
    /** True for a function declared constant (an older form of view). */
    constant: boolean;
    /** True for a function that accepts TRX. */
    payable: boolean;
    /** True for an anonymous event. */
    anonymous: boolean;
    /** The inputs, each with its name, ABI type, and whether it is indexed (events only). */
    inputs: Array<{ name: string; type: string; indexed: boolean }>;
    /** The outputs, each with its name and ABI type. */
    outputs: Array<{ name: string; type: string }>;
}
