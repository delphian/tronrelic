/**
 * @fileoverview The sanctions settings every location check needs.
 */

/**
 * What `resolveSanctionsState` decides from. Edited on `/system/sanctions`.
 *
 * Both lists hold upper-case codes in the form the resolver compares against,
 * so the service normalizes admin input before saving it and the resolver
 * never has to.
 */
export interface ISanctionsPublicConfig {
    /** Main switch. While off, no request is restricted. */
    enabled: boolean;
    /**
     * Whether a request whose country is unknown counts as restricted: no
     * `cf-ipcountry` header, Cloudflare's `XX` (could not place the address),
     * or `T1` (Tor). Off until an administrator turns it on.
     */
    restrictUnknownLocation: boolean;
    /** ISO 3166-1 alpha-2 country codes, such as `IR`. */
    countries: string[];
    /** Full ISO 3166-2 first-level region codes, such as `UA-43`. */
    regions: string[];
}
