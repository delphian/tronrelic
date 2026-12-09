/**
 * @file MAX_CONTENT_TRANSLATION_PAGE_SIZE.ts
 *
 * The most items one page of the localization page's Content tab returns.
 * Each listed item is described through its type's `describe`, which can read
 * storage, so the page is capped to keep one admin request bounded.
 */

/** Largest page of translatable items one request returns. */
export const MAX_CONTENT_TRANSLATION_PAGE_SIZE = 100;
