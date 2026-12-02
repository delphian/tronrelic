/**
 * @fileoverview Combine the country and region headers into one full region code.
 */

import { normalizeCountryCode } from './normalizeCountryCode.js';
import { REGION_CODE_PATTERN } from './REGION_CODE_PATTERN.js';

/**
 * Build the full ISO 3166-2 code for a request, such as `UA-43`.
 *
 * Cloudflare's `ip.src.region_code` holds only the region part (`43`), which
 * means nothing without its country, so the country header supplies the
 * prefix. A value that already carries a prefix, as
 * `ip.src.subdivision_1_iso_code` does on higher plans, is accepted when the
 * prefix matches the country, so either Cloudflare field can feed the header.
 * A prefix naming a different country is rejected, because the two headers
 * would then disagree about where the visitor is.
 *
 * @param country - The raw `cf-ipcountry` value.
 * @param region - The raw region header value.
 * @returns The upper-case full code, or null when either part is missing or malformed.
 */
export function normalizeRegionCode(
    country: string | null | undefined,
    region: string | null | undefined
): string | null {
    const countryCode = normalizeCountryCode(country);
    const value = typeof region === 'string' ? region.trim().toUpperCase() : '';
    let result: string | null = null;
    if (countryCode !== null && value !== '') {
        const full = value.includes('-') ? value : `${countryCode}-${value}`;
        if (REGION_CODE_PATTERN.test(full) && full.startsWith(`${countryCode}-`)) {
            result = full;
        }
    }
    return result;
}
