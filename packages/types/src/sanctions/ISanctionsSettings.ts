/**
 * @fileoverview The sanctions settings as the admin page reads them.
 */

import type { ISanctionsPublicConfig } from './ISanctionsPublicConfig.js';

/**
 * The settings plus who saved them last, so the admin page can show when the
 * list last changed and who changed it.
 *
 * The three logging fields are kept off `ISanctionsPublicConfig` because the
 * decision does not depend on them; only the sanctions module's own request
 * monitor reads them. Ranges and defaults are in `SANCTIONS_LOG_LIMITS`.
 */
export interface ISanctionsSettings extends ISanctionsPublicConfig {
    /**
     * Whether a request that matches the country or region list is logged as
     * a warning. Only list matches are logged, never unknown locations,
     * because a request the frontend server makes on a visitor's behalf
     * carries no location and would otherwise be logged constantly.
     */
    logRestrictedRequests: boolean;
    /** Minutes one source stays quiet after its warning is logged. */
    logWindowMinutes: number;
    /** Most warnings logged in one clock hour across every source. */
    logMaxPerHour: number;
    /** ISO time of the last save, or null when the defaults have never been saved. */
    updatedAt: string | null;
    /** Who saved last, or null when never saved. */
    updatedBy: string | null;
}
