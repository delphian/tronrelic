/**
 * @fileoverview Admin API client for the sanctions module, used by
 * `/system/sanctions`.
 *
 * Calls the backend's `/api/admin/system/sanctions` routes, which sit behind
 * `requireAdmin`. Requests are same-origin and carry the Better Auth session
 * cookie, so no token is handled here.
 *
 * @module modules/sanctions/api/client
 */

import type { ISanctionsSettings, ISanctionsState } from '@/types';

const BASE = '/api/admin/system/sanctions';

/** The fields the Settings tab can change in one save. */
export interface ISanctionsSettingsUpdate {
    /** The main switch. */
    enabled?: boolean;
    /** Whether a request with no usable country code is restricted. */
    restrictUnknownLocation?: boolean;
    /** Two-letter country codes, such as `IR`. */
    countries?: string[];
    /** Full region codes, such as `UA-43`. */
    regions?: string[];
    /** Whether requests matching a list are logged as warnings. */
    logRestrictedRequests?: boolean;
    /** Minutes one source stays quiet after its warning. */
    logWindowMinutes?: number;
    /** Most warnings logged in one clock hour. */
    logMaxPerHour?: number;
}

/**
 * Unwrap a response or raise its error message.
 *
 * @param response - The fetch response to check.
 * @param what - Verb phrase naming the failed action for the fallback message.
 * @returns The parsed JSON body.
 * @throws Error carrying the backend's message, so the toast shows why a save was refused.
 */
async function parse<T>(response: Response, what: string): Promise<T> {
    if (!response.ok) {
        const body = await response.json().catch(() => ({ error: `HTTP ${response.status}` }));
        throw new Error(body.error || `Failed to ${what} (HTTP ${response.status})`);
    }
    return await response.json() as T;
}

/**
 * Send a JSON request to the admin API.
 *
 * @param method - HTTP method.
 * @param path - Path below the module's admin base.
 * @param what - Verb phrase for the error message.
 * @param body - JSON body, if any.
 * @returns The parsed response.
 */
async function send<T>(method: string, path: string, what: string, body?: unknown): Promise<T> {
    const response = await fetch(`${BASE}${path}`, {
        method,
        credentials: 'include',
        headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body)
    });
    return parse<T>(response, what);
}

/**
 * Read the sanctions settings.
 *
 * @returns The current settings, with defaults for anything never saved.
 */
export async function getSanctionsSettings(): Promise<ISanctionsSettings> {
    const body = await send<{ settings: ISanctionsSettings }>('GET', '/settings', 'load settings');
    return body.settings;
}

/**
 * Change the switches or the lists. The backend normalizes and validates
 * every code, and refuses the whole save if one is malformed.
 *
 * @param patch - Fields to change.
 * @returns The settings after the change.
 */
export async function updateSanctionsSettings(patch: ISanctionsSettingsUpdate): Promise<ISanctionsSettings> {
    const body = await send<{ settings: ISanctionsSettings }>('PATCH', '/settings', 'save settings', patch);
    return body.settings;
}

/**
 * Ask the backend how it classifies the admin's own request. This is how an
 * operator confirms that Cloudflare's country and region headers arrive.
 *
 * @returns The decision under the saved settings, with the country and region read from the request.
 */
export async function checkSanctionsRequest(): Promise<ISanctionsState> {
    const body = await send<{ state: ISanctionsState }>('GET', '/check', 'check this request');
    return body.state;
}
