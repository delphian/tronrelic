/**
 * @file index.ts
 *
 * Barrel for the central curation contracts. Curation is provider-neutral core
 * infrastructure: any producer can hold an effect for a human curator, and any
 * plugin or module can register a reviewable content type. AI tools bind to it
 * through the `curationTypeId` field on `IAiToolCapability`, but curation does
 * not depend on the AI-tools types.
 */

export type {
    ICurationPreview,
    ICurationPreviewField,
    ICurationPreviewMedia
} from './ICurationPreview.js';
export type { ICurationItem, CurationItemStatus } from './ICurationItem.js';
export type { ICurationType, ICurationEditPatch } from './ICurationType.js';
export type { ICurationCommitContext } from './ICurationCommitContext.js';
export type {
    ICurationEligibleSink,
    ICurationSinkSelection,
    ICurationSinkOutcome,
    CurationSinkStatus
} from './ICurationSink.js';
export type { ICurationSinkChoices } from './ICurationSinkChoices.js';
export type {
    ICurationService,
    ICurationRegistry,
    ICurationTypeInfo,
    ICurationHoldInput
} from './ICurationService.js';
export { CURATION_DECISIONS } from './CURATION_DECISIONS.js';
export { SYSTEM_DECIDER_PREFIX } from './SYSTEM_DECIDER_PREFIX.js';
export { isSignedInCuratorId } from './isSignedInCuratorId.js';
export type { CurationDecision } from './CurationDecision.js';
export type { ICurationHistoryListOptions } from './ICurationHistoryListOptions.js';
export type { ICurationHistoryTypeOption } from './ICurationHistoryTypeOption.js';
export type { ICurationHistoryPage } from './ICurationHistoryPage.js';
