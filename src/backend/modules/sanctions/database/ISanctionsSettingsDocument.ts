/**
 * @fileoverview Stored shape of the sanctions module's settings.
 */

/**
 * The single document in `module_sanctions_settings`, found by its fixed
 * `key`. The wire form is `ISanctionsSettings`.
 */
export interface ISanctionsSettingsDocument {
    /** Always `'settings'`; the unique index on it keeps the collection to one document. */
    key: 'settings';
    /** Main switch. While off, no request is restricted. */
    enabled: boolean;
    /** Whether a request with no readable country counts as restricted. */
    restrictUnknownLocation: boolean;
    /** Upper-case ISO 3166-1 alpha-2 codes, sorted. */
    countries: string[];
    /** Upper-case full ISO 3166-2 first-level codes, sorted. */
    regions: string[];
    /**
     * Whether list matches are logged as warnings. Optional because documents
     * saved before the request monitor existed lack it; reads fall back to
     * `SANCTIONS_LOG_LIMITS` and the shipped default.
     */
    logRestrictedRequests?: boolean;
    /** Minutes one source stays quiet after its warning. */
    logWindowMinutes?: number;
    /** Most warnings logged in one clock hour. */
    logMaxPerHour?: number;
    /** Last save. */
    updatedAt: Date;
    /** Who saved it last. */
    updatedBy: string | null;
}
