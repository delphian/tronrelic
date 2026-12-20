import type { IContractEvent } from '../transaction/IContractEvent.js';
import type { ITokenTransferEvent } from '../transaction/ITokenTransferEvent.js';
import type { IBlockTransaction } from './IBlockTransaction.js';
import type { IInternalTransaction } from './IInternalTransaction.js';
import type { ISignedTransaction } from './ISignedTransaction.js';
import type { ITransactionReceiptDetail } from './ITransactionReceiptDetail.js';

/**
 * Everything the chain records about one transaction.
 *
 * `IBlockTransaction` is the summary most readers need. A reader explaining a
 * single transaction needs the rest: the signed fields (`ISignedTransaction`),
 * the whole receipt, and what the contract did inside it. Each is a field of
 * java-tron's `Transaction` or `TransactionInfo` protobuf message, or a
 * deterministic decoding of one, so any source holding both messages can fill
 * it. The signed bytes (`raw_data_hex`) are left out, because every field they
 * encode is here.
 *
 * Returned by `ITransactionDetailService`.
 */
export interface ITransactionDetail extends IBlockTransaction, ISignedTransaction {
    /** Every field of the receipt. */
    receipt: ITransactionReceiptDetail;
    /** Every internal transaction the contract ran, in order, including plain calls and rejected ones. */
    internalTransactions: IInternalTransaction[];
    /** Every event log the transaction emitted, in order, normalised but not decoded. */
    events: IContractEvent[];
    /** The events that are standard TRC-20 or TRC-721 `Transfer` events, decoded. */
    tokenTransfers: ITokenTransferEvent[];
}
