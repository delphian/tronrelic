/**
 * Which part of an account's history to list.
 *
 * These are the filters the node's account history index offers for every
 * listing, transactions, token transfers, and internal transactions alike, so
 * one query shape serves all three.
 */
export interface INodeAccountHistoryQuery {
    /** Base58 address whose history to list. */
    address: string;
    /** `from` for only what the account sent, `to` for only what it received; omit for both. */
    direction?: 'from' | 'to';
    /** Only entries at or after this time. */
    since?: Date;
    /** Only entries at or before this time. */
    until?: Date;
    /** `desc` for newest first, the default, or `asc` for oldest first. */
    order?: 'asc' | 'desc';
    /** Entries per page, 1 to 200. Defaults to 50. */
    limit?: number;
    /** Cursor from the previous page of the same query. */
    cursor?: string;
    /** False to include entries not yet confirmed. Defaults to true. */
    onlyConfirmed?: boolean;
    /** For token transfers only: the base58 address of one token contract to list. */
    tokenContract?: string;
}
