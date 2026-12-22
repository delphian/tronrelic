/**
 * @fileoverview The one calculation of when an address tag expires.
 *
 * The service withdraws a tag at this time, and the admin page, the curation
 * queue, and the AI tools show it, so they must all work it out the same way.
 */

/** One day in milliseconds, for turning a number of days into a time. */
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Work out when a claim expires from its newest evidence and its lifetime.
 *
 * @param observedAt - When the evidence was seen, as a date or as the ISO
 *   string the browser receives over the API.
 * @param expiresAfterDays - The claim's lifetime in days.
 * @returns The moment the claim is due to be withdrawn.
 */
export function getAddressTagExpiresAt(observedAt: Date | string, expiresAfterDays: number): Date {
    return new Date(new Date(observedAt).getTime() + expiresAfterDays * DAY_MS);
}
