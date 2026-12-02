/**
 * @fileoverview Plain-language wording for one sanctions decision.
 *
 * The "This request" panel and the location tester on `/system/sanctions` both
 * show a decision, and they must word it the same way so an operator comparing
 * the two is not misled by different phrasing for the same result.
 *
 * @module modules/sanctions/lib/describeSanctionsState
 */

import type { ISanctionsState } from '@/types';
import type { BadgeTone } from '../../../components/ui/Badge';

/** A decision ready to show as a badge. */
export interface ISanctionsDecisionLabel {
    /** Short sentence naming the decision and, when restricted, the rule that matched. */
    label: string;
    /** Danger when restricted, success when not. */
    tone: BadgeTone;
}

/**
 * Word a decision for the admin page.
 *
 * @param state - The decision from `resolveSanctionsState` or the backend check.
 * @returns The label and badge tone to show.
 */
export function describeSanctionsState(state: ISanctionsState): ISanctionsDecisionLabel {
    let label = 'Not restricted';
    if (state.reason === 'country') {
        label = `Restricted: ${state.matched} is on the country list`;
    } else if (state.reason === 'region') {
        label = `Restricted: ${state.matched} is on the region list`;
    } else if (state.reason === 'unknown-location') {
        label = 'Restricted: location unknown';
    }
    return { label, tone: state.restricted ? 'danger' : 'success' };
}
