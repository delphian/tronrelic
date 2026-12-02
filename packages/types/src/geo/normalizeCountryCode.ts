/**
 * @fileoverview Turn a raw `cf-ipcountry` value into a country code or nothing.
 */

/**
 * Normalize a country header value to an ISO 3166-1 alpha-2 code.
 *
 * Cloudflare sends `XX` for an address it could not place and `T1` for Tor.
 * Neither is a country, so both come back as null, the same as a missing or
 * malformed value. Callers then decide for themselves what an unknown
 * location means, rather than each one testing for the sentinels.
 *
 * @param value - The raw header value, in any case, or nothing.
 * @returns The upper-case two-letter code, or null when the location is unknown.
 */
export function normalizeCountryCode(value: string | null | undefined): string | null {
    const code = typeof value === 'string' ? value.trim().toUpperCase() : '';
    const known = /^[A-Z]{2}$/.test(code) && code !== 'XX' && code !== 'T1';
    return known ? code : null;
}
