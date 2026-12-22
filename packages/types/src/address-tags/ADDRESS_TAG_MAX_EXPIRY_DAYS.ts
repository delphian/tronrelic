/**
 * @fileoverview The longest expiry an address tag may carry.
 *
 * Shared so the service that enforces it, the AI tool that describes it, and
 * the admin form that limits its input all state the same number.
 */

/**
 * Longest expiry in days, ten years. Longer than evidence stays meaningful,
 * and short enough that the date sum never leaves the range a `Date` holds.
 */
export const ADDRESS_TAG_MAX_EXPIRY_DAYS = 3650;
