/**
 * @fileoverview The one rule deciding whether a request comes from a
 * sanctioned location.
 *
 * The backend service, any plugin that asks it, and the admin page's preview
 * all call this function, so they cannot disagree about one visitor. It is
 * pure: it reads only its arguments, stores nothing, and keeps nothing about
 * the visitor beyond the call.
 */

import { normalizeCountryCode } from '../geo/normalizeCountryCode.js';
import { normalizeRegionCode } from '../geo/normalizeRegionCode.js';
import type { ISanctionsPublicConfig } from './ISanctionsPublicConfig.js';
import type { ISanctionsState } from './ISanctionsState.js';

/**
 * Decide whether one request comes from a sanctioned location.
 *
 * With the main switch off nothing is restricted. With it on, the checks run
 * in this order: an unknown country is restricted when the settings say so; a
 * listed country is restricted; otherwise a listed region is restricted. A
 * region is only ever checked inside a known country, because Cloudflare's
 * region code is meaningless without one.
 *
 * A missing region header never restricts a request on its own. If the zone
 * has no Transform Rule sending it, the region rule simply matches nothing,
 * and the admin page shows that the header is absent.
 *
 * @param config - The settings currently in force.
 * @param country - The raw `cf-ipcountry` value, or nothing when absent.
 * @param region - The raw region header value, or nothing when absent.
 * @returns The decision, the code that matched, and the codes it was made from.
 */
export function resolveSanctionsState(
    config: ISanctionsPublicConfig,
    country: string | null | undefined,
    region: string | null | undefined
): ISanctionsState {
    const countryCode = normalizeCountryCode(country);
    const regionCode = normalizeRegionCode(country, region);
    let state: ISanctionsState = { restricted: false, reason: null, matched: null, country: countryCode, region: regionCode };
    if (config.enabled) {
        if (countryCode === null) {
            if (config.restrictUnknownLocation) {
                state = { ...state, restricted: true, reason: 'unknown-location' };
            }
        } else if (config.countries.includes(countryCode)) {
            state = { ...state, restricted: true, reason: 'country', matched: countryCode };
        } else if (regionCode !== null && config.regions.includes(regionCode)) {
            state = { ...state, restricted: true, reason: 'region', matched: regionCode };
        }
    }
    return state;
}
