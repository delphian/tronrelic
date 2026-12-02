/**
 * @fileoverview Defaults and allowed ranges for the warnings the sanctions
 * module logs when a request comes from a listed country or region.
 *
 * Shared so the backend's validation and the admin form's validation accept
 * the same values.
 */

/**
 * The two numbers that keep the warnings readable.
 *
 * - `windowMinutes`: after one warning for a source (a network range and the
 *   code it matched), further requests from it log nothing for this long. One
 *   page load sends many API requests, so without it one visit is dozens of lines.
 * - `maxPerHour`: a ceiling on warnings across every source in one clock hour,
 *   so traffic from many addresses at once cannot fill the log. The first
 *   request over the ceiling logs one line saying the rest are suppressed.
 */
export const SANCTIONS_LOG_LIMITS = {
    windowMinutes: { min: 1, max: 1440, default: 60 },
    maxPerHour: { min: 1, max: 1000, default: 50 }
} as const;
