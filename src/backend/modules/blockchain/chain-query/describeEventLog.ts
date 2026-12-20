/**
 * @fileoverview The shape in which AI tools return one event log.
 *
 * Both transaction tools, the ClickHouse trace and the node lookup, return a
 * transaction's event logs. Building the entry in one place keeps the two
 * identical, so a model that has read one can read the other.
 */
import { decodeKnownEvent, eventSignature } from './chainSignatures.js';
import { cutText } from './cutText.js';

/**
 * Describe one event log for a model: decoded into named fields when it is a
 * well-known event, and otherwise as its raw topics and data, with the data
 * cut because a contract can emit kilobytes of it.
 *
 * @param index - The log's position in the transaction, which identifies it.
 * @param emitter - Base58 address of the contract that emitted it.
 * @param topics - The log's topics, `topics[0]` first, hex without `0x`.
 * @param data - The log's non-indexed data, hex without `0x`.
 * @returns The entry: `event` names the signature when known, `fields` holds
 *   the decoded fields or null, and `topics` and `data` appear only when the
 *   event was not decoded.
 */
export function describeEventLog(index: number, emitter: string, topics: string[], data: string): Record<string, unknown> {
    const decoded = decodeKnownEvent(topics, data);
    return {
        index,
        emitter,
        event: topics[0] ? eventSignature(topics[0]) : null,
        fields: decoded?.fields ?? null,
        ...(decoded ? {} : { topics, data: cutText(data) })
    };
}
