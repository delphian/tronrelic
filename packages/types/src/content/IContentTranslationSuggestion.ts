/**
 * @file IContentTranslationSuggestion.ts
 *
 * What a translation Suggest request returns. The request itself saves
 * nothing. The editor's Suggest button places the values in its fields for the
 * administrator to review before saving, and "Translate all" saves them
 * published straight away. Either way the result also carries what the model
 * said about its work and what the run cost. A suggestion that adds a TRON
 * address or a link to another site is refused rather than returned.
 */

import type { TranslationValues } from './TranslationValues.js';

/**
 * A machine translation of one item into one language, for review.
 */
export interface IContentTranslationSuggestion {
    /**
     * The suggested values, one per declared field. A `url` field is never
     * translated; it carries the existing translation's value, or an empty
     * string when there is none.
     */
    values: TranslationValues;

    /** The model's remarks for the reviewer, such as terms it was unsure of, or null. */
    notes: string | null;

    /** Provider that ran the request. */
    providerId: string;

    /** Model that answered. */
    model: string;

    /** Cost in US dollars as the provider reported it, or null when it could not price the run. */
    costUsd: number | null;

    /** Tokens sent to and received from the model. */
    usage: {
        inputTokens: number;
        outputTokens: number;
    };
}
