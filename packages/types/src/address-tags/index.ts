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
export type { IAddressTagCreateInput } from './IAddressTagCreateInput.js';
export type { IAddressTagManualExpiry } from './IAddressTagManualExpiry.js';
export { ADDRESS_TAG_MAX_EXPIRY_DAYS } from './ADDRESS_TAG_MAX_EXPIRY_DAYS.js';
export { getAddressTagExpiresAt } from './getAddressTagExpiresAt.js';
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
export type { AddressTagJudgementDecision } from './AddressTagJudgementDecision.js';
export type { AddressTagJudgementConfidence } from './AddressTagJudgementConfidence.js';
export type { AddressTagJudgementEvidenceKind } from './AddressTagJudgementEvidenceKind.js';
export type { IAddressTagJudgementEvidence } from './IAddressTagJudgementEvidence.js';
export type { IAddressTagJudgementAuthor } from './IAddressTagJudgementAuthor.js';
export type { IAddressTagJudgementProposal } from './IAddressTagJudgementProposal.js';
export type { IAddressTagJudgementInput } from './IAddressTagJudgementInput.js';
export type { IAddressTagRecordedChange } from './IAddressTagRecordedChange.js';
export type { IAddressTagJudgement } from './IAddressTagJudgement.js';
export type { IAddressTagJudgementQuery } from './IAddressTagJudgementQuery.js';
export type { IAddressTagJudgementPage } from './IAddressTagJudgementPage.js';
export type { IAddressTagJudgementLedger } from './IAddressTagJudgementLedger.js';
export { ADDRESS_TAG_JUDGEMENT_DECISIONS } from './ADDRESS_TAG_JUDGEMENT_DECISIONS.js';
export { ADDRESS_TAG_JUDGEMENT_CONFIDENCES } from './ADDRESS_TAG_JUDGEMENT_CONFIDENCES.js';
export { ADDRESS_TAG_JUDGEMENT_EVIDENCE_KINDS } from './ADDRESS_TAG_JUDGEMENT_EVIDENCE_KINDS.js';
export { ADDRESS_TAG_JUDGEMENT_LIMITS } from './ADDRESS_TAG_JUDGEMENT_LIMITS.js';
