/**
 * One event a contract emitted, decoded by the contract's own ABI.
 *
 * A contract's event index decodes each log against the ABI the contract
 * published, so every event the contract declares arrives with named fields,
 * not only the well-known ones. The decoded fields are an open record because
 * each event has its own arguments; their names and values come from the ABI,
 * so any decoder holding it fills them the same way.
 */
export interface INodeContractEvent {
    /** The transaction that emitted the event. */
    txId: string;
    /** Block the transaction is in. */
    blockNumber: number;
    /** When the block was produced. */
    timestamp: Date;
    /** The event's position within its transaction's logs. */
    eventIndex: number;
    /** Base58 address of the contract that emitted the event. */
    contractAddress: string;
    /** Base58 address of the contract whose code emitted it, when that differs, as through a proxy. */
    callerContractAddress?: string;
    /** The event's name, such as `Transfer`. */
    name: string;
    /** The event's declaration, such as `Transfer(address indexed from, address indexed to, uint256 value)`. */
    signature: string;
    /** Decoded arguments by name. Addresses are base58; numbers are decimal strings. */
    fields: Record<string, string>;
    /** Each argument's ABI type, by name. */
    fieldTypes: Record<string, string>;
    /** True when the index had not yet seen the block confirmed. */
    unconfirmed: boolean;
}
