/**
 * @fileoverview Decodes one row from TronGrid's contract event index.
 *
 * - A row of `/v1/contracts/<address>/events` is one log, decoded by the contract's own ABI.
 * - `result` holds each argument twice, by position (`"0"`) and by name; `result_type` gives each named argument's ABI type.
 * - Address arguments arrive as `0x` 20-byte hex; contract addresses are base58.
 * - `caller_contract_address` names the contract whose code ran, which differs from the emitter behind a proxy.
 */
import type { INodeContractEvent } from '@/types';
import { protoAddress, protoNumber, protoRecord, protoText } from '../protobufValues.js';
import { optionalField } from './optionalField.js';

/**
 * Decode one event row.
 *
 * @param raw - The row.
 * @returns The event, with arguments by name and addresses base58.
 */
export function decodeContractEvent(raw: unknown): INodeContractEvent {
    const row = protoRecord(raw);
    const result = protoRecord(row.result);
    const resultType = protoRecord(row.result_type);
    const contractAddress = protoAddress(row.contract_address);
    const callerContractAddress = protoAddress(row.caller_contract_address);
    const names = Object.keys(resultType).length > 0
        ? Object.keys(resultType)
        : Object.keys(result).filter(key => !/^\d+$/.test(key));

    return {
        txId: protoText(row.transaction_id) ?? '',
        blockNumber: protoNumber(row.block_number),
        timestamp: new Date(protoNumber(row.block_timestamp)),
        eventIndex: protoNumber(row.event_index),
        contractAddress,
        ...optionalField('callerContractAddress', callerContractAddress && callerContractAddress !== contractAddress ? callerContractAddress : undefined),
        name: protoText(row.event_name) ?? '',
        signature: protoText(row.event) ?? '',
        fields: Object.fromEntries(names.map(name => [name, readArgument(result[name], resultType[name])])),
        fieldTypes: Object.fromEntries(names.map(name => [name, String(resultType[name] ?? '')])),
        unconfirmed: row._unconfirmed === true
    };
}

/**
 * Render one decoded argument as text, converting an address to base58 so it
 * matches every other address the platform returns.
 *
 * @param value - The argument as the index decoded it.
 * @param type - Its ABI type, when the index reported one.
 * @returns The argument as text.
 */
function readArgument(value: unknown, type: unknown): string {
    let text: string;
    if (type === 'address' && typeof value === 'string') {
        text = protoAddress(value);
    } else if (typeof value === 'string') {
        text = value;
    } else {
        text = JSON.stringify(value ?? null);
    }
    return text;
}
