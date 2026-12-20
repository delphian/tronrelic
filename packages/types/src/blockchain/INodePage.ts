/**
 * One page of a list read from the node or its index.
 *
 * Lists such as an account's history run to many thousands of entries, so they
 * are read a page at a time. The cursor is opaque: pass it back with the same
 * query to read the next page. It is null on the last page.
 */
export interface INodePage<T> {
    /** The entries on this page, in the order asked for. */
    items: T[];
    /** Cursor for the next page, or null when there is none. */
    nextCursor: string | null;
}
