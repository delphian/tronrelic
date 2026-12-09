/**
 * @file IContentTranslationProgress.ts
 *
 * How far one language has got across every translatable content item,
 * whatever type owns it. The localization page's Languages tab shows it next
 * to the interface text counts, so an operator can judge a language's
 * readiness from one place instead of visiting each content owner's admin page.
 */

/**
 * Content translation counts for one language. `published`, `stale`,
 * `drafts`, and `missing` divide `items` between them with no overlap;
 * `proposals` is counted separately because a proposal can sit beside a
 * translation in any of those states.
 */
export interface IContentTranslationProgress {
    /** Language code, such as `zh`. */
    language: string;

    /** Translatable items that are not soft-deleted, across every translatable type. */
    items: number;

    /** Items with a live, up-to-date, published translation into the language. */
    published: number;

    /** Items with a live translation whose English changed since it was saved. */
    stale: number;

    /** Items with a live, up-to-date translation that is not published. */
    drafts: number;

    /** Items with no live saved translation into the language. */
    missing: number;

    /** Items with a proposed translation into the language waiting for review. */
    proposals: number;

    /**
     * True when a translatable type holds more items than one summary reads,
     * so every count above covers only part of that type. The Languages tab
     * states this beside the counts, because `missing` can otherwise read
     * zero while omitted items still need translating.
     */
    truncated: boolean;
}
