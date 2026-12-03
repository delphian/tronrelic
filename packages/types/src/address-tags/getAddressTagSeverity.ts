/**
 * @fileoverview Classify one address tag against the severity list.
 *
 * Every surface that marks a dangerous address asks this question, so the
 * lookup is built once at module load rather than scanned on each call. The
 * address chip asks it for every tag on every address it renders, and a dense
 * table renders dozens of chips at a time.
 */

import { ADDRESS_TAG_SEVERITIES } from './ADDRESS_TAG_SEVERITIES.js';
import type { IAddressTagSeverityEntry } from './IAddressTagSeverityEntry.js';

/** Lookup index over {@link ADDRESS_TAG_SEVERITIES}, keyed by lowercased tag text. */
const SEVERITY_BY_TAG: ReadonlyMap<string, IAddressTagSeverityEntry> = new Map(
    ADDRESS_TAG_SEVERITIES.map((entry) => [entry.tag.toLowerCase(), entry])
);

/**
 * Classify one tag.
 *
 * Matching ignores case and surrounding whitespace so that a tag which reached
 * storage before the current validation, or through a direct edit in the
 * `/system/database` collection browser, still classifies. A tag stored as
 * `USDT:Frozen` reads identically to the real thing to a person, and silently
 * failing to warn on it is the worst outcome available here.
 *
 * @param tag - Tag text as stored on the assignment, passed straight through
 *        so the caller does not have to normalize it first.
 * @returns The matching entry, or `undefined` when the tag carries no severity.
 *          That is the common case, since most tags are human labels.
 */
export function getAddressTagSeverity(tag: string): IAddressTagSeverityEntry | undefined {
    const result = SEVERITY_BY_TAG.get(tag.trim().toLowerCase());

    return result;
}
