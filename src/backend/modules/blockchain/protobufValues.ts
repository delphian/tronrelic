/**
 * @fileoverview Reading java-tron's protobuf values out of a parsed JSON reply.
 *
 * Every decoder of a node reply reads the same kinds of field, so they read
 * them through these helpers and agree on what a missing field means.
 *
 * - java-tron leaves a field out at its default value, so a missing number is 0 and a missing time is no time.
 * - A reply parsed with exact integers carries an int64 above 2^53 as a decimal string.
 * - An address arrives as base58 when the request set `visible`, as `41`-prefixed hex otherwise, and as `0x`-prefixed 20-byte hex inside decoded event arguments.
 */
import type { IResourceUsage } from '@/types';
import { toVerifiedBase58 } from '../../lib/tron-address.js';

/** Read a protobuf integer as a number, 0 when java-tron left it out at its default. */
export function protoNumber(value: unknown): number {
    const parsed = Number(value ?? 0);
    return Number.isFinite(parsed) ? parsed : 0;
}

/** Read a protobuf integer as exact decimal text, `'0'` when java-tron left it out at its default. */
export function protoDecimal(value: unknown): string {
    return value === undefined || value === null || value === '' ? '0' : String(value);
}

/**
 * Read an epoch-millisecond field as a time. A field left out, or 0, means the
 * event never happened, so it is reported as no time rather than 1970.
 *
 * @param value - The field.
 * @returns The time, or undefined when there is none.
 */
export function protoTime(value: unknown): Date | undefined {
    const ms = protoNumber(value);
    return ms > 0 ? new Date(ms) : undefined;
}

/** Read a nested message, an empty record when java-tron left it out. */
export function protoRecord(value: unknown): Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** Read a repeated message field, an empty list when java-tron left it out. */
export function protoList(value: unknown): Array<Record<string, unknown>> {
    return Array.isArray(value) ? value.map(protoRecord) : [];
}

/** Read a text field, undefined when it is missing or empty. */
export function protoText(value: unknown): string | undefined {
    return typeof value === 'string' && value !== '' ? value : undefined;
}

/**
 * Read an address field as base58, whichever form it arrived in. A value that
 * does not convert is kept as it arrived, so nothing the node sent is lost.
 *
 * @param value - The field: base58, `41` hex, or `0x` 20-byte hex.
 * @returns The base58 address, the raw text when it does not convert, or an
 *   empty string when the field is missing.
 */
export function protoAddress(value: unknown): string {
    return typeof value === 'string' && value !== '' ? (toVerifiedBase58(value) ?? value) : '';
}

/**
 * Project receipt usage and fee into `IResourceUsage`, or undefined when the
 * resource was neither consumed nor charged, matching the summary's rule that
 * optional fields are absent rather than zero placeholders.
 *
 * @param consumed - Units drawn (`energy_usage_total` or `net_usage`).
 * @param feeSun - TRX burned in sun (`energy_fee` or `net_fee`).
 * @returns The usage, or undefined when both are zero.
 */
export function protoResourceUsage(consumed: unknown, feeSun: unknown): IResourceUsage | undefined {
    const units = protoNumber(consumed);
    const fee = protoNumber(feeSun);
    return units || fee ? { consumed: units, feeSun: fee } : undefined;
}
