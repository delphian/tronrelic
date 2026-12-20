/**
 * @fileoverview Decodes one account permission from a node reply.
 *
 * - java-tron omits a permission's `type` and `id` at their defaults, which are `Owner` and 0, so the owner permission usually arrives with neither.
 * - An active permission's `operations` is 32 bytes of hex; bit n, read as `(byte[n/8] >> (n % 8)) & 1`, allows contract type n.
 * - With `visible` set, key addresses arrive base58.
 */
import type { INodeAccountPermission } from '@/types';
import { protoAddress, protoList, protoNumber, protoRecord, protoText } from '../protobufValues.js';
import { contractTypeName } from './contractTypeName.js';

/**
 * Decode one permission.
 *
 * @param raw - The permission message, such as `owner_permission`.
 * @param defaults - The type and id to report when java-tron left them out, which differ for owner and witness permissions.
 * @returns The permission, with its operations listed by contract type name when it carries a mask.
 */
export function decodePermission(raw: unknown, defaults: { type: string; id: number }): INodeAccountPermission {
    const fields = protoRecord(raw);
    const mask = protoText(fields.operations);

    return {
        type: protoText(fields.type) ?? defaults.type,
        id: fields.id === undefined ? defaults.id : protoNumber(fields.id),
        name: protoText(fields.permission_name) ?? '',
        threshold: protoNumber(fields.threshold),
        parentId: protoNumber(fields.parent_id),
        ...(mask ? { operations: decodeOperations(mask), operationsMask: mask } : {}),
        keys: protoList(fields.keys).map(key => ({ address: protoAddress(key.address), weight: protoNumber(key.weight) }))
    };
}

/**
 * List the contract types an operations mask allows.
 *
 * @param mask - The mask as hex.
 * @returns The allowed contract types, in id order; empty when the text is not hex.
 */
export function decodeOperations(mask: string): string[] {
    const operations: string[] = [];
    if (/^([0-9a-fA-F]{2})+$/.test(mask)) {
        const bytes = mask.match(/../g) ?? [];
        bytes.forEach((byteHex, byteIndex) => {
            const byte = parseInt(byteHex, 16);
            for (let bit = 0; bit < 8; bit++) {
                if ((byte >> bit) & 1) {
                    operations.push(contractTypeName(byteIndex * 8 + bit));
                }
            }
        });
    }
    return operations;
}
