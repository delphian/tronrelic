/**
 * @fileoverview Decodes a block from `/wallet/getblock`, with a slice of its transactions.
 *
 * - Read without `visible`, so addresses are `41` hex, which the shared transaction decoder expects.
 * - A block beyond the chain's head arrives as `{}`.
 * - A block carries no receipts, so its transactions have no fee, resources, or events.
 * - Only the requested slice is decoded, because recovering each signer costs a signature recovery.
 */
import type { INodeBlock } from '@/types';
import { decodeSignedTransaction } from '../decodeSignedTransaction.js';
import { protoAddress, protoNumber, protoRecord, protoText } from '../protobufValues.js';
import type { TronGridTransaction } from '../tron-grid.client.js';
import { optionalField } from './optionalField.js';

/**
 * Decode a block.
 *
 * @param raw - The reply.
 * @param offset - Position of the first transaction to decode.
 * @param limit - Most transactions to decode.
 * @returns The block, or null when the reply names no block.
 */
export function decodeNodeBlock(raw: Record<string, unknown>, offset: number, limit: number): INodeBlock | null {
    const header = protoRecord(protoRecord(raw.block_header).raw_data);
    const id = protoText(raw.blockID);
    let block: INodeBlock | null = null;

    if (id) {
        const number = protoNumber(header.number);
        const timestamp = new Date(protoNumber(header.timestamp));
        const all = Array.isArray(raw.transactions) ? raw.transactions as TronGridTransaction[] : [];

        block = {
            number,
            id,
            parentHash: protoText(header.parentHash) ?? '',
            timestamp,
            witnessAddress: protoAddress(header.witness_address),
            witnessSignature: protoText(protoRecord(raw.block_header).witness_signature) ?? '',
            txTrieRoot: protoText(header.txTrieRoot) ?? '',
            ...optionalField('accountStateRoot', protoText(header.accountStateRoot)),
            version: protoNumber(header.version),
            transactionCount: all.length,
            transactionOffset: offset,
            transactions: all.slice(offset, offset + limit).flatMap(transaction => {
                const signed = decodeSignedTransaction(transaction);
                return signed ? [{ ...signed, blockNumber: number, timestamp }] : [];
            })
        };
    }

    return block;
}
