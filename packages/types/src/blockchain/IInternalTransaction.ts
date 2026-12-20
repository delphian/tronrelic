/**
 * One internal transaction a contract ran while a transaction executed.
 *
 * java-tron records every internal call, value-bearing or not, in the
 * receipt's `internal_transactions`, as the `InternalTransaction` protobuf
 * message. This type mirrors that message, so any source holding the receipt
 * can fill every field. It differs from `IInternalTransfer`, which keeps only
 * the entries that moved value and splits them per token; a reader explaining
 * what a contract did needs the plain calls and the rejected ones too.
 */
export interface IInternalTransaction {
    /** Position in the receipt's list, starting at 0. */
    index: number;
    /** The internal transaction's own hash, hex. */
    hash: string;
    /** Base58 address of the contract or account that made the call (`caller_address`). */
    from: string;
    /** Base58 address the call went to (`transferTo_address`). */
    to: string;
    /** Decoded note naming the kind of call, such as `call`, `create`, or a staking note. */
    note: string;
    /** True when the call was rejected, so nothing it carried moved. */
    rejected: boolean;
    /**
     * Values attached to the call, one per asset (`callValueInfo`). `tokenId`
     * is absent for TRX and holds the TRC-10 id otherwise. `amount` is a
     * decimal string in the asset's base units, because a TRC-10 amount can
     * exceed 2^53.
     */
    values: Array<{ tokenId?: string; amount: string }>;
    /** java-tron's free-text `extra` field, absent when empty. */
    extra?: string;
}
