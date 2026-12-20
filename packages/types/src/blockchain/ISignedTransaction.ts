/**
 * The fields of a TRON transaction that the signer wrote, beyond the summary.
 *
 * java-tron's `Transaction` protobuf message carries these in `raw_data` and
 * beside it: the full contract parameter, the permission it was signed under,
 * the signatures, the fee limit, the expiry, and the reference block. They are
 * fixed once the transaction is signed, so any source holding the transaction,
 * whether a node, a block, or an indexed listing, fills them the same way.
 * Combined with `IBlockTransaction` they describe a transaction without its
 * receipt; `ITransactionDetail` adds the receipt.
 */
export interface ISignedTransaction {
    /**
     * Every field of the contract's parameter, for every contract type, such
     * as a delegation's `resource` and `lock_period`. The field names are the
     * ones java-tron's protocol defines for that contract type, so any source
     * holding the transaction fills them identically; the record is open only
     * because each of TRON's contract types has its own fields. Addresses are
     * base58 and protobuf integers are decimal strings, because an int64 can
     * exceed 2^53. Other byte fields are hex.
     */
    parameters: Record<string, unknown>;
    /**
     * Permission slot on the account that authorized the transaction: 0 owner,
     * 1 witness, 2 and up an active permission. It says which keys may sign,
     * not which key did; see `signers`.
     */
    permissionId: number;
    /** The signatures exactly as on chain, hex. Their order carries no meaning. */
    signatures: string[];
    /**
     * Distinct keys recovered from the signatures, in signature order. These
     * are the keys that actually signed, which can differ from the sender when
     * the account granted another key a permission. A signature that cannot be
     * recovered is left out, so a shorter list than `signatures` means one
     * was unreadable.
     */
    signers: string[];
    /** Most TRX the signer allowed for energy, in sun (`fee_limit`). Absent when not set. */
    feeLimitSun?: number;
    /** When the transaction stopped being acceptable to the network (`expiration`). */
    expiration?: Date;
    /**
     * Time the signer stamped on the transaction, in epoch milliseconds as a
     * decimal string (`raw_data.timestamp`). The chain does not check it, so
     * it can be any int64. Absent when not set.
     */
    signerTimestampMs?: string;
    /** Reference block bytes the signer named, hex (`ref_block_bytes`). */
    refBlockBytes: string;
    /** Reference block hash the signer named, hex (`ref_block_hash`). */
    refBlockHash: string;
    /** Reference block number, as a decimal string (`ref_block_num`). Absent when not set, which is usual. */
    refBlockNum?: string;
    /** How many contracts the transaction carries. Always 1 on TRON today; the fields above describe the first. */
    contractCount: number;
}
