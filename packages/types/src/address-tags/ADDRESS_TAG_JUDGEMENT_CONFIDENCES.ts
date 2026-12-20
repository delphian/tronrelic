/**
 * @fileoverview Every judgement confidence level, as a list.
 *
 * Shared by the backend's validation and the admin form's choice, so the two
 * cannot disagree on which levels exist.
 */

import type { AddressTagJudgementConfidence } from './AddressTagJudgementConfidence.js';

/** Every value of {@link AddressTagJudgementConfidence}, lowest first. */
export const ADDRESS_TAG_JUDGEMENT_CONFIDENCES: readonly AddressTagJudgementConfidence[] = ['low', 'medium', 'high'];
