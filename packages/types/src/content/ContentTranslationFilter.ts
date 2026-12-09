/**
 * @file ContentTranslationFilter.ts
 *
 * The status filter on the localization page's Content tab. An operator
 * working through a language wants the items that still need work, so the
 * list can be narrowed to one state of the translation into that language.
 */

/**
 * Which items to list, judged by their translation into the chosen language.
 *
 * - `all`: every item, whatever its state.
 * - `missing`: no live saved translation (none, or only a soft-deleted one).
 * - `stale`: a live translation whose English has changed since it was saved.
 * - `draft`: a live, up-to-date translation that is not published.
 * - `published`: a live, up-to-date, published translation.
 * - `proposal`: a proposed translation is waiting for review.
 */
export type ContentTranslationFilter = 'all' | 'missing' | 'stale' | 'draft' | 'published' | 'proposal';
