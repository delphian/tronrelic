import type { IBlockTransaction } from './IBlockTransaction.js';
import type { ISignedTransaction } from './ISignedTransaction.js';

/**
 * A block as the node stores it, with a page of its transactions.
 *
 * Mirrors java-tron's `Block` message: the header, and the signed transactions
 * it holds. A block does not carry receipts, so each transaction has its
 * signed fields and the block's number and time, but no fee, resources, or
 * events; read a transaction by id for those. A block can hold more than a
 * thousand transactions, so they are returned a slice at a time.
 */
export interface INodeBlock {
    /** Block height. */
    number: number;
    /** Block id (`blockID`), hex. */
    id: string;
    /** The previous block's id, hex. */
    parentHash: string;
    /** When the block was produced. */
    timestamp: Date;
    /** Base58 address of the Super Representative that produced it. */
    witnessAddress: string;
    /** The producer's signature over the header, hex. */
    witnessSignature: string;
    /** Root of the block's transaction tree, hex. */
    txTrieRoot: string;
    /** Root of the account state, hex, when the header carries one. */
    accountStateRoot?: string;
    /** Block version, which rises with protocol upgrades. */
    version: number;
    /** How many transactions the block holds. */
    transactionCount: number;
    /** Position in the block of the first transaction returned. */
    transactionOffset: number;
    /** The requested slice of the block's transactions, in block order. */
    transactions: Array<IBlockTransaction & ISignedTransaction>;
}
