/**
 * @fileoverview Reduce an address's tags to the warnings among them.
 *
 * The address chip and the counterparty check both need "which of these tags
 * are warnings, in a stable order", so the answer is computed here once.
 */

import { ADDRESS_TAG_SEVERITIES } from './ADDRESS_TAG_SEVERITIES.js';
import { getAddressTagSeverity } from './getAddressTagSeverity.js';
import type { IAddressTagSeverityEntry } from './IAddressTagSeverityEntry.js';

/**
 * Reduce an address's full tag list to just the warnings on it.
 *
 * Results come back in the order {@link ADDRESS_TAG_SEVERITIES} declares rather
 * than the order the tags arrived in, so an address carrying both a sanctions
 * listing and a freeze always describes them the same way. Storage returns tags
 * ordered by text, which would otherwise put the freeze first purely because
 * `u` sorts after `o`.
 *
 * @param tags - Every tag on one address.
 * @returns The classified subset, empty for the great majority of addresses.
 *          A caller treats a non-empty result as "this address is flagged".
 */
export function getAddressTagWarnings(tags: readonly string[]): IAddressTagSeverityEntry[] {
    const matched = new Set<IAddressTagSeverityEntry>();
    tags.forEach((tag) => {
        const entry = getAddressTagSeverity(tag);
        if (entry) {
            matched.add(entry);
        }
    });
    const result = ADDRESS_TAG_SEVERITIES.filter((entry) => matched.has(entry));

    return result;
}
