/**
 * @fileoverview Decodes one internal transaction from TronGrid's account history index.
 *
 * - A row of `/v1/accounts/<address>/internal-transactions` carries its own `tx_id` and `block_timestamp`.
 * - An entry nested in a transaction row's `internal_transactions` carries neither, so the caller passes the parent's.
 * - Addresses are `41` hex; `data.note` is plain text, unlike the hex note in a receipt.
 * - `data.call_value` maps a token to an amount, where the key `_` is TRX and any other key is a TRC-10 token id.
 */
import type { INodeInternalTransaction } from '@/types';
import { protoAddress, protoDecimal, protoNumber, protoRecord, protoText } from '../protobufValues.js';

/**
 * Decode one internal transaction.
 *
 * @param raw - The row or nested entry.
 * @param parent - The transaction it belongs to, for a nested entry that does not name it.
 * @returns The internal transaction.
 */
export function decodeIndexedInternalTransaction(
    raw: unknown,
    parent?: { txId: string; timestampMs: unknown; unconfirmed: boolean }
): INodeInternalTransaction {
    const fields = protoRecord(raw);
    const data = protoRecord(fields.data);

    return {
        txId: protoText(fields.tx_id) ?? parent?.txId ?? '',
        hash: protoText(fields.internal_tx_id) ?? '',
        timestamp: new Date(protoNumber(fields.block_timestamp ?? parent?.timestampMs)),
        from: protoAddress(fields.from_address),
        to: protoAddress(fields.to_address),
        note: protoText(data.note) ?? '',
        rejected: data.rejected === true,
        values: readCallValues(data.call_value),
        unconfirmed: fields._unconfirmed === true || parent?.unconfirmed === true
    };
}

/**
 * Read the amounts an internal transaction moved, TRX first.
 *
 * JavaScript lists an object's number-like keys before its other keys, so a
 * TRC-10 token id such as `1002000` always comes before TRX's `_` key, whatever
 * order the reply was written in. Placing TRX first explicitly keeps the order
 * stable and puts the native coin where a reader looks for it.
 *
 * @param callValue - The `call_value` map from the reply.
 * @returns One entry per token: TRX without a `tokenId`, then each TRC-10 token by id.
 */
function readCallValues(callValue: unknown): INodeInternalTransaction['values'] {
    const entries = Object.entries(protoRecord(callValue));
    const trx = entries.filter(([token]) => token === '_').map(([, amount]) => ({ amount: protoDecimal(amount) }));
    const tokens = entries.filter(([token]) => token !== '_').map(([token, amount]) => ({ tokenId: token, amount: protoDecimal(amount) }));
    return [...trx, ...tokens];
}
