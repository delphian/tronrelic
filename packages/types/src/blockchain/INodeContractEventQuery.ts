/**
 * Which of a contract's events to list.
 *
 * These are the filters the node's contract event index offers.
 */
export interface INodeContractEventQuery {
    /** Base58 address of the contract whose events to list. */
    contractAddress: string;
    /** Only events with this name, such as `Transfer`. */
    eventName?: string;
    /** Only events in this block. */
    blockNumber?: number;
    /** Only events at or after this time. */
    since?: Date;
    /** Only events at or before this time. */
    until?: Date;
    /** `desc` for newest first, the default, or `asc` for oldest first. */
    order?: 'asc' | 'desc';
    /** Events per page, 1 to 200. Defaults to 50. */
    limit?: number;
    /** Cursor from the previous page of the same query. */
    cursor?: string;
    /** False to include events not yet confirmed. Defaults to true. */
    onlyConfirmed?: boolean;
}
