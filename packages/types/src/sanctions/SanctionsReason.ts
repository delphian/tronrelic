/**
 * @fileoverview Why a request was restricted.
 */

/**
 * Which rule restricted a request. A caller logging the decision, or an admin
 * reading it, needs to know whether the visitor's country, their region, or
 * an unknown location was the cause, because each is fixed in a different way.
 *
 * - `country` — the country is on the list.
 * - `region` — the country is not listed, but the region is.
 * - `unknown-location` — the country could not be read and unknown locations are restricted.
 */
export type SanctionsReason = 'country' | 'region' | 'unknown-location';
