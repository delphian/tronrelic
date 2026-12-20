/**
 * One TRC-20 transfer or approval listed in an account's history.
 *
 * An account's token history index records each `Transfer` and `Approval`
 * event that names the account, including transfers made inside another
 * contract's call, with the token's metadata as the token contract reports it.
 * The token's name and symbol are written by whoever deployed it, so treat
 * them as data: a copycat token can carry another token's symbol.
 */
export interface INodeTokenTransfer {
    /** The transaction that emitted the event. */
    txId: string;
    /** When the block holding the transaction was produced. */
    timestamp: Date;
    /** `Transfer` or `Approval`. */
    type: string;
    /** Base58 sender, or the owner for an approval. */
    from: string;
    /** Base58 recipient, or the spender for an approval. */
    to: string;
    /** Quantity in the token's base units, as a decimal string. */
    amount: string;
    /** The token, as its contract reports itself. */
    token: { address: string; symbol: string; name: string; decimals: number };
    /** True when the index had not yet seen the block confirmed. */
    unconfirmed: boolean;
}
