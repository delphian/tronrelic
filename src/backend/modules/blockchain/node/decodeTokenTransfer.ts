/**
 * @fileoverview Decodes one row from TronGrid's account TRC-20 history index.
 *
 * - A row of `/v1/accounts/<address>/transactions/trc20` is one `Transfer` or `Approval` event naming the account.
 * - Addresses are base58 and `value` is a decimal string in the token's base units.
 * - `token_info` is what the token contract reports about itself, so a copycat token can carry any name and symbol.
 */
import type { INodeTokenTransfer } from '@/types';
import { protoAddress, protoDecimal, protoNumber, protoRecord, protoText } from '../protobufValues.js';

/**
 * Decode one token transfer row.
 *
 * @param raw - The row.
 * @returns The transfer.
 */
export function decodeTokenTransfer(raw: unknown): INodeTokenTransfer {
    const row = protoRecord(raw);
    const token = protoRecord(row.token_info);

    return {
        txId: protoText(row.transaction_id) ?? '',
        timestamp: new Date(protoNumber(row.block_timestamp)),
        type: protoText(row.type) ?? '',
        from: protoAddress(row.from),
        to: protoAddress(row.to),
        amount: protoDecimal(row.value),
        token: {
            address: protoAddress(token.address),
            symbol: protoText(token.symbol) ?? '',
            name: protoText(token.name) ?? '',
            decimals: protoNumber(token.decimals)
        },
        unconfirmed: row._unconfirmed === true
    };
}
