/**
 * A read-only call to a contract method, run by the node without a transaction.
 *
 * The node executes the call against the current state and returns its answer,
 * signing and storing nothing, so it changes no state and costs nothing. A
 * method that writes state still runs, and its changes are discarded.
 */
export interface INodeContractCallRequest {
    /** Base58 address of the contract to call. */
    contractAddress: string;
    /** The method's signature, such as `balanceOf(address)`. */
    functionSignature: string;
    /**
     * The arguments, each with its ABI type, such as
     * `{ type: 'address', value: 'T…' }`. Addresses may be base58. Omit when
     * the method takes none or `parameterHex` is given.
     */
    arguments?: Array<{ type: string; value: unknown }>;
    /** The arguments already ABI-encoded, hex without `0x`. Used instead of `arguments`. */
    parameterHex?: string;
    /** ABI types of the method's outputs, such as `['uint256']`, to decode the answer. */
    outputTypes?: string[];
    /** Base58 address to run the call as, for a method that reads its caller. Defaults to the zero address. */
    callerAddress?: string;
    /** TRX to send with the call, in sun, for a payable method. */
    callValueSun?: number;
}
