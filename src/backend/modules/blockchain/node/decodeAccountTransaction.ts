/**
 * @fileoverview Decodes one transaction row from TronGrid's account history index.
 *
 * - A row of `/v1/accounts/<address>/transactions` is the signed transaction plus `blockNumber`, `block_timestamp`, and part of the receipt.
 * - The receipt part covers fees and resources, and amounts such as `withdraw_amount` for the types that carry them.
 * - The contract's `Permission_id` is left out of the row, so a row never says which permission signed it.
 * - `ret[0].fee` is the transaction's total fee.
 */
import type { INodeAccountTransaction } from '@/types';
import { decodeSignedTransaction } from '../decodeSignedTransaction.js';
import { protoList, protoNumber, protoRecord, protoResourceUsage } from '../protobufValues.js';
import type { TronGridTransaction } from '../tron-grid.client.js';
import { decodeIndexedInternalTransaction } from './decodeIndexedInternalTransaction.js';
import { optionalField } from './optionalField.js';

/**
 * Decode one transaction row.
 *
 * @param raw - The row.
 * @returns The transaction, or null when the row carries no contract, which
 *   is how a row the index could not describe arrives.
 */
export function decodeAccountTransaction(raw: unknown): INodeAccountTransaction | null {
    const row = protoRecord(raw);
    const signed = typeof row.txID === 'string' ? decodeSignedTransaction(row as unknown as TronGridTransaction) : null;
    let transaction: INodeAccountTransaction | null = null;

    if (signed) {
        // The row leaves Permission_id out, so the decoder's 0 would wrongly name the owner permission.
        const { permissionId: _omitted, ...fields } = signed;
        const unconfirmed = row._unconfirmed === true;
        const ret = protoRecord(protoList(row.ret)[0]);

        transaction = {
            ...fields,
            blockNumber: protoNumber(row.blockNumber),
            timestamp: new Date(protoNumber(row.block_timestamp)),
            feeSun: protoNumber(ret.fee),
            ...optionalField('energy', protoResourceUsage(row.energy_usage_total, row.energy_fee)),
            ...optionalField('bandwidth', protoResourceUsage(row.net_usage, row.net_fee)),
            receipt: {
                energyTotal: protoNumber(row.energy_usage_total),
                energyFromCallerResources: protoNumber(row.energy_usage),
                energyFeeSun: protoNumber(row.energy_fee),
                bandwidthUsed: protoNumber(row.net_usage),
                bandwidthFeeSun: protoNumber(row.net_fee),
                withdrawAmountSun: protoNumber(row.withdraw_amount),
                unfreezeAmountSun: protoNumber(row.unfreeze_amount),
                withdrawExpireAmountSun: protoNumber(row.withdraw_expire_amount)
            },
            internalTransactions: protoList(row.internal_transactions).map(entry => decodeIndexedInternalTransaction(entry, {
                txId: signed.txId,
                timestampMs: row.block_timestamp,
                unconfirmed
            })),
            unconfirmed
        };
    }

    return transaction;
}
