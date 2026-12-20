/**
 * @fileoverview Every judgement decision, as a list.
 *
 * The backend validates against this list and the admin form offers it as a
 * choice, so a decision added to the type reaches both without a second copy
 * to keep in step.
 */

import type { AddressTagJudgementDecision } from './AddressTagJudgementDecision.js';

/** Every value of {@link AddressTagJudgementDecision}, in the order the admin form lists them. */
export const ADDRESS_TAG_JUDGEMENT_DECISIONS: readonly AddressTagJudgementDecision[] = ['assert', 'withdraw', 'hedge', 'challenge', 'note'];
