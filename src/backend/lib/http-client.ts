/**
 * @file http-client.ts
 *
 * The backend's shared axios client for outbound HTTP, so timeouts, the
 * User-Agent, error messages, and the address guard are set in one place.
 *
 * Callers: the external data vendors (TronGrid, TronScan, CoinGecko,
 * GeckoTerminal, whose base URLs are fixed in code or set by an admin on
 * `/system/system`) and the `tronrelic-fetch-url` AI tool, whose URLs a model
 * chooses. Plugins get a separate client as `context.http`, built in
 * `loaders/plugins.ts`.
 *
 * - Connects only to public addresses, checked at connection time on every
 *   request and every redirect hop (see `createPublicOnlyAgents.ts`). A vendor
 *   base URL on a private network, such as a self-hosted full node, is refused.
 * - Ignores the `HTTP_PROXY` and `HTTPS_PROXY` environment variables, because a
 *   proxy would resolve the target host itself where the check cannot see it.
 * - Do not set `httpVersion: 2` on a request: axios's HTTP/2 transport ignores
 *   the configured agents, so the check would not run.
 */

import axios, { type AxiosInstance } from 'axios';
import { createPublicOnlyAgents } from './createPublicOnlyAgents.js';

/** Default per-request timeout. A caller with a longer deadline passes its own `timeout`. */
const DEFAULT_TIMEOUT_MS = 10_000;

/** User-Agent sent unless a request sets its own, so vendors can identify and contact the site. */
const DEFAULT_USER_AGENT = 'TronRelic/2.0 (+https://tronrelic.com)';

/**
 * Rewrite a rejected request's message to name the HTTP status and status text.
 * Axios's own message for a failed status does not include the status text,
 * and callers log `error.message`, so this is what makes a log line say what
 * the server answered. A rejection without a response, such as a refused
 * connection or a timeout, keeps its own message.
 *
 * @param error - The rejection axios produced.
 * @returns A rejected promise carrying the same error, so the request still fails.
 */
function rejectWithStatusMessage(error: { message: string; response?: { status: number; statusText: string } }): Promise<never> {
    if (error.response) {
        error.message = `HTTP ${error.response.status}: ${error.response.statusText}`;
    }
    return Promise.reject(error);
}

/**
 * Build the shared client: default timeout and User-Agent, the public-only
 * agents for both protocols, no environment proxy, and status text in error
 * messages.
 *
 * @returns The configured axios instance.
 */
function createHttpClient(): AxiosInstance {
    const client = axios.create({
        timeout: DEFAULT_TIMEOUT_MS,
        headers: {
            'User-Agent': DEFAULT_USER_AGENT
        },
        ...createPublicOnlyAgents(),
        proxy: false
    });
    client.interceptors.response.use(undefined, rejectWithStatusMessage);
    return client;
}

/** The shared outbound client; refuses every non-public address. */
export const httpClient = createHttpClient();
