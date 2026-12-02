/**
 * @fileoverview The answer `resolveSanctionsState` gives for one request.
 */

import type { SanctionsReason } from './SanctionsReason.js';

/**
 * Whether one request comes from a restricted location, and why.
 *
 * The normalized country and region are returned alongside the decision so
 * the admin page can show an operator what the backend read from their own
 * request, which is how they confirm the Cloudflare region header arrives.
 */
export interface ISanctionsState {
    /** True when the request must be treated as coming from a sanctioned location. */
    restricted: boolean;
    /** Which rule matched, or null when the request is not restricted. */
    reason: SanctionsReason | null;
    /** The listed code that matched, such as `IR` or `UA-43`, or null. */
    matched: string | null;
    /** The request's country code, or null when unknown. */
    country: string | null;
    /** The request's full region code, or null when the header was absent or unusable. */
    region: string | null;
}
