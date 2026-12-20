/**
 * @fileoverview Decodes TronGrid's two replies for one transaction into `ITransactionDetail`.
 *
 * The transaction detail cache keeps both replies exactly as TronGrid sent
 * them and decodes them on every read, so a field decoded here reaches every
 * transaction already cached. The decoding lives apart from the service so it
 * can be tested without a database or a provider.
 *
 * - `/wallet/gettransactionbyid` carries the signed transaction: type, parameter, signatures, fee limit, expiry, memo.
 * - `/wallet/gettransactioninfobyid` carries the receipt: block, time, fees, resources, return data, logs, internal transactions.
 * - java-tron leaves a field out at its default value, so a missing amount is 0 and a missing flag is false.
 * - Both replies are parsed with exact integers, so an int64 above 2^53 arrives as a decimal string.
 */
import type { IInternalTransaction, ITokenTransferEvent, ITransactionDetail, ITransactionReceiptDetail } from '@/types';
import { toVerifiedBase58 } from '../../lib/tron-address.js';
import { decodeTransferEvent, normalizeContractEvents } from './contract-events.js';
import { decodeSignedTransaction } from './decodeSignedTransaction.js';
import { protoAddress, protoDecimal, protoNumber, protoResourceUsage } from './protobufValues.js';
import { TronGridClient, type TronGridTransaction, type TronGridTransactionInfo } from './tron-grid.client.js';

/**
 * Decode one transaction from its signed form and its receipt.
 *
 * @param rawTx - The `/wallet/gettransactionbyid` reply, which holds the call and its signatures.
 * @param info - The `/wallet/gettransactioninfobyid` reply, which holds everything the block's execution produced.
 * @returns The detail, or null when the transaction carries no contract and so describes nothing.
 */
export function buildTransactionDetail(rawTx: TronGridTransaction, info: TronGridTransactionInfo): ITransactionDetail | null {
    const signed = decodeSignedTransaction(rawTx);
    let detail: ITransactionDetail | null = null;

    if (signed) {
        const events = normalizeContractEvents(rawTx.txID, info.log);
        const energy = protoResourceUsage(info.receipt?.energy_usage_total, info.receipt?.energy_fee);
        const bandwidth = protoResourceUsage(info.receipt?.net_usage, info.receipt?.net_fee);

        detail = {
            ...signed,
            blockNumber: protoNumber(info.blockNumber),
            timestamp: new Date(protoNumber(info.blockTimeStamp)),
            status: signed.status !== 'UNKNOWN' ? signed.status : (info.receipt?.result || 'UNKNOWN'),
            feeSun: protoNumber(info.fee),
            ...(energy ? { energy } : {}),
            ...(bandwidth ? { bandwidth } : {}),
            receipt: buildReceipt(info),
            internalTransactions: (info.internal_transactions ?? []).map(toInternalTransaction),
            events,
            tokenTransfers: events
                .map(event => decodeTransferEvent(event))
                .filter((transfer): transfer is ITokenTransferEvent => transfer !== undefined)
        };
    }

    return detail;
}

/**
 * Map every field of the receipt reply onto `ITransactionReceiptDetail`.
 *
 * @param info - The receipt reply.
 * @returns The receipt, with each field java-tron left out set to its default.
 */
function buildReceipt(info: TronGridTransactionInfo): ITransactionReceiptDetail {
    const resources: NonNullable<TronGridTransactionInfo['receipt']> = info.receipt ?? {};
    const total = protoNumber(resources.energy_usage_total);
    const fromCaller = protoNumber(resources.energy_usage);
    const fromDeployer = protoNumber(resources.origin_energy_usage);
    const contractAddress = info.contract_address ? toVerifiedBase58(info.contract_address) : null;

    return {
        ...(resources.result ? { result: resources.result } : {}),
        failed: info.result === 'FAILED',
        message: TronGridClient.decodeMemo(info.resMessage),
        ...(contractAddress ? { contractAddress } : {}),
        contractResult: Array.isArray(info.contractResult) ? info.contractResult : [],
        feeSun: protoNumber(info.fee),
        energy: {
            total,
            fromCallerResources: fromCaller,
            fromDeployer,
            paidByBurningTrx: Math.max(0, total - fromCaller - fromDeployer),
            penalty: protoNumber(resources.energy_penalty_total),
            feeSun: protoNumber(resources.energy_fee)
        },
        bandwidth: {
            used: protoNumber(resources.net_usage),
            feeSun: protoNumber(resources.net_fee)
        },
        packingFeeSun: protoNumber(info.packingFee),
        withdrawAmountSun: protoNumber(info.withdraw_amount),
        unfreezeAmountSun: protoNumber(info.unfreeze_amount),
        withdrawExpireAmountSun: protoNumber(info.withdraw_expire_amount),
        cancelUnfreezeV2AmountSun: Object.fromEntries(
            (info.cancel_unfreezeV2_amount ?? []).map(entry => [entry.key, protoNumber(entry.value)])
        ),
        ...(info.assetIssueID ? { assetIssueId: info.assetIssueID } : {}),
        exchangeId: protoDecimal(info.exchange_id),
        exchangeReceivedAmount: protoDecimal(info.exchange_received_amount),
        exchangeInjectAnotherAmount: protoDecimal(info.exchange_inject_another_amount),
        exchangeWithdrawAnotherAmount: protoDecimal(info.exchange_withdraw_another_amount),
        shieldedTransactionFeeSun: protoNumber(info.shielded_transaction_fee),
        ...(info.orderId ? { orderId: info.orderId } : {}),
        orderDetails: (info.orderDetails ?? []).map(toOrderDetail)
    };
}

/**
 * Map one entry of the receipt's `internal_transactions` onto
 * `IInternalTransaction`, keeping plain calls and rejected ones, which the
 * value-transfer decoder used by block sync drops.
 *
 * @param internal - One raw internal transaction.
 * @param index - Its position in the receipt, which is its identity within the transaction.
 * @returns The internal transaction.
 */
function toInternalTransaction(internal: Record<string, unknown>, index: number): IInternalTransaction {
    const values = Array.isArray(internal.callValueInfo) ? internal.callValueInfo as Array<Record<string, unknown>> : [];

    return {
        index,
        hash: typeof internal.hash === 'string' ? internal.hash : '',
        from: protoAddress(internal.caller_address),
        to: protoAddress(internal.transferTo_address),
        note: TronGridClient.decodeMemo(typeof internal.note === 'string' ? internal.note : undefined) ?? '',
        rejected: internal.rejected === true,
        values: values.map(toCallValue),
        ...(typeof internal.extra === 'string' && internal.extra ? { extra: internal.extra } : {})
    };
}

/**
 * Map one `callValueInfo` entry, which is TRX when it names no token.
 *
 * @param entry - One raw value entry.
 * @returns The value, with the amount as a decimal string.
 */
function toCallValue(entry: Record<string, unknown>): { tokenId?: string; amount: string } {
    return {
        ...(typeof entry.tokenId === 'string' && entry.tokenId ? { tokenId: entry.tokenId } : {}),
        amount: protoDecimal(entry.callValue)
    };
}

/**
 * Map one market order fill. The order book contracts are switched off on
 * mainnet, but older receipts can still carry fills.
 *
 * @param entry - One raw `orderDetails` entry.
 * @returns The fill, with ids hex and quantities as decimal strings.
 */
function toOrderDetail(entry: unknown): ITransactionReceiptDetail['orderDetails'][number] {
    const fields = (typeof entry === 'object' && entry !== null ? entry : {}) as Record<string, unknown>;

    return {
        makerOrderId: typeof fields.makerOrderId === 'string' ? fields.makerOrderId : '',
        takerOrderId: typeof fields.takerOrderId === 'string' ? fields.takerOrderId : '',
        fillSellQuantity: protoDecimal(fields.fillSellQuantity),
        fillBuyQuantity: protoDecimal(fields.fillBuyQuantity)
    };
}
