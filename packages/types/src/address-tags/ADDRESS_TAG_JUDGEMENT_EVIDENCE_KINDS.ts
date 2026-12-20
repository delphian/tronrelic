/**
 * @fileoverview Every judgement evidence kind, as a list.
 *
 * Shared by the backend's validation and the admin form's choice.
 */

import type { AddressTagJudgementEvidenceKind } from './AddressTagJudgementEvidenceKind.js';

/** Every value of {@link AddressTagJudgementEvidenceKind}, in the order the admin form lists them. */
export const ADDRESS_TAG_JUDGEMENT_EVIDENCE_KINDS: readonly AddressTagJudgementEvidenceKind[] = ['transaction', 'address', 'url', 'other'];
