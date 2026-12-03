/**
 * @fileoverview Barrel for the address-tags domain types — the published
 * contract consumers couple to via the `'address-tags'` registry service.
 */

export type {
    IAddressTagPair,
    IAddressTag,
    IAddressTagSource,
    IAddressTagGroup,
    IAddressTagRename,
    IAddressTagListQuery,
    IAddressTagSearchQuery,
    IAddressTagCount,
    IAddressTagSummaryQuery,
    IAddressTagSummary,
    IAddressTagAssertion,
    IAddressTagSyncResult,
    IAddressTagDeleteByTagResult,
    IAddressTagService
} from './IAddressTagService.js';
export type { IAddressTagDefinition } from './IAddressTagDefinition.js';
export type { IAddressTagSourceDefinition } from './IAddressTagSourceDefinition.js';
export type { IAddressTagDefinitionSyncResult } from './IAddressTagDefinitionSyncResult.js';
export type { IAddressTagPrefixQuery } from './IAddressTagPrefixQuery.js';
export type { AddressTagSeverity } from './AddressTagSeverity.js';
export type { IAddressTagSeverityEntry } from './IAddressTagSeverityEntry.js';
export { ADDRESS_TAG_SEVERITIES } from './ADDRESS_TAG_SEVERITIES.js';
export { getAddressTagSeverity } from './getAddressTagSeverity.js';
export { getAddressTagWarnings } from './getAddressTagWarnings.js';
export { ADDRESS_TAG_BATCH_LIMIT } from './ADDRESS_TAG_BATCH_LIMIT.js';
export { getTagsByAddressesInBatches } from './getTagsByAddressesInBatches.js';
