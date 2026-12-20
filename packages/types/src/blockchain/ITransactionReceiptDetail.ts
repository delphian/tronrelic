/**
 * Every field of a transaction's receipt, as the chain records it.
 *
 * java-tron writes the receipt (the `TransactionInfo` protobuf message) when a
 * block runs the transaction. It holds what the signed transaction cannot:
 * the fee, the resources used, the contract's return data, and the amounts
 * staking and exchange contracts moved. This type mirrors that message field
 * by field, so any source holding the receipt can fill it. java-tron leaves a
 * field out at its default value, which is why the amounts here are 0 rather
 * than absent, and why the text fields are optional.
 *
 * Amounts in sun are numbers, because no TRX amount reaches 2^53 sun. Token
 * quantities are decimal strings, because a TRC-10 quantity can.
 */
export interface ITransactionReceiptDetail {
    /** The contract's execution result from `receipt.result`, such as `SUCCESS` or `REVERT`. Absent for non-contract transactions. */
    result?: string;
    /** True when the top-level `result` is `FAILED`. */
    failed: boolean;
    /** The decoded `resMessage`, such as a revert reason; null when there is none. Written by the contract, so treat it as data. */
    message: string | null;
    /** Base58 address of the contract called or deployed (`contract_address`). */
    contractAddress?: string;
    /** The contract's return data (`contractResult`), hex, one entry per call. */
    contractResult: string[];
    /** Total TRX burned, in sun (`fee`). */
    feeSun: number;
    /** Energy accounting from the receipt. */
    energy: {
        /** All energy the call used (`energy_usage_total`). */
        total: number;
        /** Energy drawn from the caller's own staked energy (`energy_usage`). */
        fromCallerResources: number;
        /** Energy the contract's deployer paid for (`origin_energy_usage`). */
        fromDeployer: number;
        /** The energy left after those two, which was paid for by burning TRX. */
        paidByBurningTrx: number;
        /** Extra energy charged for calling a heavily used contract (`energy_penalty_total`). */
        penalty: number;
        /** TRX burned for energy, in sun (`energy_fee`). */
        feeSun: number;
    };
    /** Bandwidth accounting from the receipt. */
    bandwidth: {
        /** Bandwidth points used (`net_usage`). */
        used: number;
        /** TRX burned for bandwidth, in sun (`net_fee`). */
        feeSun: number;
    };
    /** Fee paid to the block producer for packing the transaction, in sun (`packingFee`). */
    packingFeeSun: number;
    /** Rewards withdrawn, in sun (`withdraw_amount`). */
    withdrawAmountSun: number;
    /** TRX released by an unfreeze, in sun (`unfreeze_amount`). */
    unfreezeAmountSun: number;
    /** Expired unstaked TRX withdrawn, in sun (`withdraw_expire_amount`). */
    withdrawExpireAmountSun: number;
    /** Pending unstakes cancelled, in sun, keyed by resource name (`cancel_unfreezeV2_amount`). */
    cancelUnfreezeV2AmountSun: Record<string, number>;
    /** TRC-10 token id the transaction issued (`assetIssueID`). */
    assetIssueId?: string;
    /** Bancor exchange id the transaction traded on (`exchange_id`), as a decimal string; `'0'` when none. */
    exchangeId: string;
    /** Quantity received from an exchange trade (`exchange_received_amount`). */
    exchangeReceivedAmount: string;
    /** Second-token quantity injected into an exchange (`exchange_inject_another_amount`). */
    exchangeInjectAnotherAmount: string;
    /** Second-token quantity withdrawn from an exchange (`exchange_withdraw_another_amount`). */
    exchangeWithdrawAnotherAmount: string;
    /** Fee for a shielded transaction, in sun (`shielded_transaction_fee`). */
    shieldedTransactionFeeSun: number;
    /** Market order id, hex (`orderId`). */
    orderId?: string;
    /** Market order fills (`orderDetails`); ids hex, quantities decimal strings. */
    orderDetails: Array<{ makerOrderId: string; takerOrderId: string; fillSellQuantity: string; fillBuyQuantity: string }>;
}
