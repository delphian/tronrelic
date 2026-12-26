/**
 * @fileoverview Puts one recorded tag change into words.
 *
 * Every ledger entry carries text, and both the Judgements tab and the AI tool
 * show it. Writing the sentence once here means neither has to interpret the
 * structured fields to say what happened.
 */

import type { IAddressTagManualExpiry, IAddressTagRecordedChange } from '@/types';
import { getAddressTagExpiresAt } from '@/types';

/** The claim name that means a person added the tag, rather than a machine source. */
export const MANUAL_CLAIM = 'manual';

/** State an expiry as the day it falls on, since a tag's lifetime is counted in days. */
function describeExpiry(expiry: IAddressTagManualExpiry | null | undefined): string {
    return expiry
        ? `expires ${getAddressTagExpiresAt(expiry.observedAt, expiry.expiresAfterDays).toISOString().slice(0, 10)} UTC`
        : 'never expires';
}

/**
 * Describe a tag change for a reader of the ledger.
 *
 * @param change - What happened.
 * @returns One or two plain sentences.
 */
export function describeRecordedChange(change: IAddressTagRecordedChange): string {
    const byHand = change.claim === MANUAL_CLAIM;
    const endedTag = change.previousTag ?? change.tag;
    const stillLive = change.stillLive ? ` "${endedTag}" is still on the address through another claim.` : '';
    let text: string;
    switch (change.kind) {
        case 'added':
            text = `Tag "${change.tag}" added ${byHand ? 'by hand' : `by source ${change.claim}`}; it ${describeExpiry(change.expiry)}.`;
            break;
        case 'removed':
            text = byHand
                ? `Hand-added tag "${change.tag}" removed.${stillLive}`
                : `Tag "${change.tag}" withdrawn by source ${change.claim}.${stillLive}`;
            break;
        case 'expired':
            text = byHand
                ? `Hand-added tag "${change.tag}" expired with no newer evidence.${stillLive}`
                : `Tag "${change.tag}" from source ${change.claim} expired with no newer evidence.${stillLive}`;
            break;
        case 'renamed':
            text = `Tag "${endedTag}" renamed to "${change.tag}".${stillLive}`;
            break;
        case 'expiry-changed':
            text = `Hand-added tag "${change.tag}" now ${describeExpiry(change.expiry)}. Before this change it was recorded as "${describeExpiry(change.previousExpiry)}".`;
            break;
    }
    return text;
}
