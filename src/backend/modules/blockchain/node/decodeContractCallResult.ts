/**
 * @fileoverview Decodes the node's answer to a read-only contract call.
 *
 * - `/wallet/triggerconstantcontract` reports a reverted call as `result.result: true` with a `message` and `transaction.ret[0].ret: 'FAILED'`, so success needs all three checked.
 * - Read with `visible` set, so `result.message` is text.
 * - A revert reason, when the contract gave one, is the ABI-encoded `Error(string)` in `constant_result`.
 * - `logs` holds the events a successful call would have emitted.
 */
import TronWeb from 'tronweb';
import type { INodeContractCallResult } from '@/types';
import { normalizeContractEvents } from '../contract-events.js';
import { protoAddress, protoList, protoNumber, protoRecord, protoText } from '../protobufValues.js';
import { splitAbiTuple } from './splitAbiTuple.js';

/** Selector of Solidity's `Error(string)`, which prefixes a revert reason. */
const ERROR_SELECTOR = '08c379a0';

/**
 * Decode a call's answer.
 *
 * @param raw - The reply.
 * @param outputTypes - ABI types of the method's outputs, to decode the return data; empty to leave it as hex.
 * @returns The answer.
 */
export function decodeContractCallResult(raw: Record<string, unknown>, outputTypes: string[]): INodeContractCallResult {
    const result = protoRecord(raw.result);
    const transaction = protoRecord(raw.transaction);
    const returnData = Array.isArray(raw.constant_result) ? raw.constant_result.map(entry => String(entry ?? '')) : [];
    const nodeMessage = protoText(result.message);
    const failed = result.result !== true || nodeMessage !== undefined || protoRecord(protoList(transaction.ret)[0]).ret === 'FAILED';
    const reason = failed ? decodeRevertReason(returnData[0]) : null;
    const message = [nodeMessage, reason].filter((part): part is string => Boolean(part)).join(': ');

    return {
        success: !failed,
        message: message || (failed ? 'The call failed and the node gave no reason.' : null),
        returnData,
        decoded: !failed && outputTypes.length > 0 ? decodeOutputs(returnData[0], outputTypes) : null,
        energyUsed: protoNumber(raw.energy_used),
        energyPenalty: protoNumber(raw.energy_penalty),
        events: normalizeContractEvents(protoText(transaction.txID) ?? '', protoList(raw.logs) as unknown as Parameters<typeof normalizeContractEvents>[1])
    };
}

/**
 * Read the reason a contract gave for reverting.
 *
 * @param data - The return data, hex.
 * @returns The reason, or null when the data is not an `Error(string)`.
 */
function decodeRevertReason(data: string | undefined): string | null {
    let reason: string | null = null;
    if (data && data.toLowerCase().startsWith(ERROR_SELECTOR)) {
        try {
            reason = String(TronWeb.utils.abi.decodeParams([], ['string'], `0x${data.slice(ERROR_SELECTOR.length)}`, false)[0]);
        } catch {
            reason = null;
        }
    }
    return reason;
}

/**
 * Decode return data by the caller's output types, rendering each value as
 * text so it serialises without losing precision.
 *
 * @param data - The return data, hex.
 * @param types - The output types.
 * @returns One text value per type, or null when the data does not decode by those types.
 */
function decodeOutputs(data: string | undefined, types: string[]): string[] | null {
    let decoded: string[] | null = null;
    if (data) {
        try {
            const values = TronWeb.utils.abi.decodeParams([], types, `0x${data}`, false);
            decoded = values.map((value, index) => renderValue(value, types[index]));
        } catch {
            decoded = null;
        }
    }
    return decoded;
}

/**
 * Render one decoded value: integers as decimal text, addresses as base58,
 * lists and tuples as JSON of rendered values.
 *
 * @param value - The value TronWeb decoded.
 * @param type - Its ABI type.
 * @returns The value as text.
 */
function renderValue(value: unknown, type: string): string {
    let text: string;
    if (type === 'address' && typeof value === 'string') {
        text = protoAddress(value);
    } else if (typeof value === 'string') {
        text = value;
    } else if (Array.isArray(value)) {
        text = JSON.stringify(renderEntries(value, type));
    } else if (isBigNumber(value) || typeof value === 'boolean' || typeof value === 'number') {
        text = String(value);
    } else {
        text = JSON.stringify(value ?? null);
    }
    return text;
}

/**
 * Render the entries of a decoded array or tuple against the type that
 * describes each one.
 *
 * TronWeb returns both an array and a tuple as a JavaScript array, but their
 * types are read differently: every entry of an array shares the one element
 * type, while each member of a tuple declares its own. Giving a tuple's members
 * one shared type would leave an `address` member as `0x` hex rather than
 * base58, so the two cases are kept apart here.
 *
 * @param entries - The decoded entries, in the order the type declares them.
 * @param type - The ABI type of the whole value: `<element>[]` for an array, `(member,member)` for a tuple.
 * @returns One rendered text value per entry.
 */
function renderEntries(entries: unknown[], type: string): string[] {
    let rendered: string[];
    const arrayStart = type.endsWith(']') ? type.lastIndexOf('[') : -1;
    if (arrayStart > 0) {
        const elementType = type.slice(0, arrayStart);
        rendered = entries.map(entry => renderValue(entry, elementType));
    } else if (type.startsWith('(') && type.endsWith(')')) {
        const memberTypes = splitAbiTuple(type.slice(1, -1));
        rendered = entries.map((entry, index) => renderValue(entry, memberTypes[index] ?? ''));
    } else {
        rendered = entries.map(entry => renderValue(entry, ''));
    }
    return rendered;
}

/** True for the BigNumber objects TronWeb returns for integers. */
function isBigNumber(value: unknown): boolean {
    return typeof value === 'object' && value !== null && '_isBigNumber' in value;
}
