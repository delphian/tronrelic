/**
 * @fileoverview Look up the tags on any number of addresses through the
 * address-tags service, which accepts at most `ADDRESS_TAG_BATCH_LIMIT` per call.
 *
 * A busy address can have thousands of counterparties, and a caller that tags
 * all of them in one call is refused outright, losing every tag rather than
 * the ones past the limit. Splitting the lookup here keeps that rule in one
 * place for every in-process caller.
 */

import { ADDRESS_TAG_BATCH_LIMIT } from './ADDRESS_TAG_BATCH_LIMIT.js';
import type { IAddressTag, IAddressTagService } from './IAddressTagService.js';

/**
 * Look up the stored tags on a set of addresses of any size, one service call
 * per batch.
 *
 * Duplicates are dropped before the list is split, because the service counts
 * them against its limit. The batches run one after another rather than at
 * once, so a large lookup adds database queries in sequence instead of in a
 * burst. A failed batch rejects the whole lookup, as one call would, so a
 * caller never mistakes a partial answer for a complete one.
 *
 * @param service - The address-tags service, or anything offering its `getTagsByAddresses`.
 * @param addresses - Every address to look up; duplicates are fine.
 * @returns Every stored assignment on those addresses, in batch order.
 */
export async function getTagsByAddressesInBatches(
    service: Pick<IAddressTagService, 'getTagsByAddresses'>,
    addresses: readonly string[]
): Promise<IAddressTag[]> {
    const unique = [...new Set(addresses)];
    const records: IAddressTag[] = [];
    for (let start = 0; start < unique.length; start += ADDRESS_TAG_BATCH_LIMIT) {
        records.push(...await service.getTagsByAddresses(unique.slice(start, start + ADDRESS_TAG_BATCH_LIMIT)));
    }

    return records;
}
