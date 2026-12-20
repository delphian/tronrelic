/**
 * One internal transaction listed in an account's history.
 *
 * An internal transaction is a call a contract made while a transaction ran.
 * An account's history index lists the ones that touched the account, with
 * the transaction they belong to. Unlike `IInternalTransaction`, which is read
 * from one transaction's receipt, these carry no position within the
 * transaction, because the index does not record it.
 */
export interface INodeInternalTransaction {
    /** The transaction the call ran in. */
    txId: string;
    /** The internal transaction's own hash, hex. */
    hash: string;
    /** When the block holding the transaction was produced. */
    timestamp: Date;
    /** Base58 address that made the call. */
    from: string;
    /** Base58 address the call went to. */
    to: string;
    /** The note naming the kind of call, such as `call` or `create`. */
    note: string;
    /** True when the call was rejected, so nothing it carried moved. */
    rejected: boolean;
    /** Values attached to the call; `tokenId` is absent for TRX. Amounts are decimal strings in base units. */
    values: Array<{ tokenId?: string; amount: string }>;
    /** True when the index had not yet seen the block confirmed. */
    unconfirmed: boolean;
}
