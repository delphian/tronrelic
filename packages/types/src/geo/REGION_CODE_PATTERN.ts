/**
 * @fileoverview The form a full first-level region code takes.
 */

/**
 * A full ISO 3166-2 first-level code: the two-letter country, a hyphen, and
 * one to three letters or digits for the region, such as `US-TX` or `UA-43`.
 * Stored lists and admin input use this form, because a bare region code such
 * as `43` means a different place in every country.
 */
export const REGION_CODE_PATTERN = /^[A-Z]{2}-[A-Z0-9]{1,3}$/;
