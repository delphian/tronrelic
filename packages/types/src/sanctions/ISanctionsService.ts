/**
 * @fileoverview The sanctions contract other components depend on.
 */

import type { IHttpRequest } from '../http/IHttpRequest.js';
import type { ISanctionsPublicConfig } from './ISanctionsPublicConfig.js';
import type { ISanctionsState } from './ISanctionsState.js';

/**
 * What a module or plugin may ask of the sanctions module, published in the
 * service registry as `'sanctions'`.
 *
 * A component that offers something a US person may not provide to a
 * sanctioned location, such as a paid referral link, asks here before serving
 * it, and serves a plain alternative when the answer is `restricted`.
 */
export interface ISanctionsService {
    /**
     * Read the settings currently in force.
     *
     * @returns The main switch, the unknown-location rule, and both lists.
     */
    getPublicConfig(): Promise<ISanctionsPublicConfig>;

    /**
     * Resolve a location the caller has already read from a request.
     *
     * @param country - The raw `cf-ipcountry` value, or nothing when absent.
     * @param region - The raw region header value, or nothing when absent.
     * @returns The decision and the codes it was made from.
     */
    resolveLocation(country: string | null | undefined, region: string | null | undefined): Promise<ISanctionsState>;

    /**
     * Resolve a visitor's request, reading the country and region headers
     * itself so callers never need the header names.
     *
     * @param req - The visitor's request; only its headers are read.
     * @returns The decision and the codes it was made from.
     */
    resolveRequest(req: Pick<IHttpRequest, 'headers'>): Promise<ISanctionsState>;
}
