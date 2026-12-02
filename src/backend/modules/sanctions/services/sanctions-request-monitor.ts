/**
 * @fileoverview Logs a warning when a backend request comes from a country or
 * region on the sanctions lists, once per source per quiet window.
 *
 * Runs in front of the `/api` router, so it sees browser API calls and the
 * page-view beacon each page load sends. It never delays or changes a request:
 * the module's middleware starts `observe()` and moves on.
 *
 * - Only list matches are logged. An unknown location is not, because every
 *   server-to-server call from the frontend arrives without location headers.
 * - The match is decided by the same `resolveRequest` every component uses, so
 *   nothing is logged while the main switch is off.
 * - The visitor's address is never logged. The source is a salted hash of its
 *   network range, the same range the MCP module limits anonymous callers by.
 */

import { createHash } from 'node:crypto';
import type { ISanctionsState, ISystemLogService } from '@/types';
import { networkOf } from '../../mcp/services/AnonymousCallerKeyer.js';
import type { ISanctionsLogSettings, SanctionsService } from './sanctions.service.js';
import type { ISanctionsMonitorStore } from './sanctions-monitor-store.js';

/** Milliseconds in one hour, the span the warning ceiling counts over. */
const HOUR_MS = 3_600_000;

/** How long one monitor failure warning covers, so a database outage logs once per interval. */
const FAILURE_REPORT_INTERVAL_MS = 600_000;

/** Source id shared by every request whose address could not be read. */
const UNKNOWN_SOURCE = 'unknown';

/** The parts of a request the monitor reads. */
export interface ISanctionsMonitoredRequest {
    /** Request headers; the location headers and `referer` are read. */
    headers: Record<string, string | string[] | undefined>;
    /** Visitor address resolved through the trusted proxy chain. */
    ip?: string;
    /** HTTP method, logged so an operator can tell a page view from an action. */
    method: string;
    /** Request path without its query string. */
    path: string;
    /** Signed-in account id, when there is one. */
    userId?: string;
}

/** Collaborators the monitor is built from. */
export interface ISanctionsRequestMonitorDependencies {
    /** The location check and the logging settings, from the same cache. */
    sanctions: Pick<SanctionsService, 'resolveRequest' | 'getLogSettings'>;
    /** De-duplication markers and the hourly counter. */
    store: ISanctionsMonitorStore;
    /** Secret mixed into the source hash, so it cannot be turned back into a network range. */
    sourceHashSalt: string;
    /** Module logger; warnings land on the Logs tab of `/system/sanctions`. */
    logger: ISystemLogService;
    /** Clock in milliseconds, injected so tests can move time. */
    now?: () => number;
}

/**
 * Whether a decision came from one of the lists, which is the only kind the
 * monitor logs.
 */
function isListMatch(state: ISanctionsState): boolean {
    return state.restricted && (state.reason === 'country' || state.reason === 'region') && state.matched !== null;
}

/**
 * Read a header as one string, taking the first value when it repeats.
 */
function headerValue(value: string | string[] | undefined): string | undefined {
    return Array.isArray(value) ? value[0] : value;
}

/**
 * Reduce a `referer` header to its path, so a warning names the page the
 * visitor was on without carrying any query-string tokens.
 *
 * @param referer - The raw header.
 * @returns The path, or null when absent or unparseable.
 */
function refererPath(referer: string | undefined): string | null {
    let path: string | null = null;
    if (referer) {
        try {
            path = new URL(referer).pathname;
        } catch {
            path = null;
        }
    }
    return path;
}

/**
 * Logs list matches with de-duplication and an hourly ceiling.
 */
export class SanctionsRequestMonitor {
    private readonly now: () => number;
    private lastFailureReportedAt = Number.NEGATIVE_INFINITY;

    /**
     * @param deps - The location check, storage, salt, logger, and clock.
     */
    constructor(private readonly deps: ISanctionsRequestMonitorDependencies) {
        this.now = deps.now ?? Date.now;
    }

    /**
     * Check one request and log a warning when it matches a list and its
     * source has not been logged within the quiet window. Never rejects, so
     * the middleware can start it without waiting.
     *
     * @param request - The request as the middleware read it.
     */
    async observe(request: ISanctionsMonitoredRequest): Promise<void> {
        try {
            const state = await this.deps.sanctions.resolveRequest(request);
            if (isListMatch(state)) {
                const settings = await this.deps.sanctions.getLogSettings();
                if (settings.logRestrictedRequests) {
                    await this.warnOnce(request, state, settings);
                }
            }
        } catch (error) {
            this.reportFailure(error);
        }
    }

    /**
     * Log the warning if this source and code are not inside their quiet
     * window and the hour's ceiling has room. The first warning over the
     * ceiling says the rest are suppressed, so the gap in the log is explained.
     *
     * @param request - The matching request.
     * @param state - The decision, carrying the matched code.
     * @param settings - The quiet window and the hourly ceiling.
     */
    private async warnOnce(request: ISanctionsMonitoredRequest, state: ISanctionsState, settings: ISanctionsLogSettings): Promise<void> {
        const source = this.sourceOf(request.ip);
        const fresh = await this.deps.store.claim(`seen:${state.matched}:${source}`, settings.logWindowMinutes * 60);
        if (fresh) {
            const hour = Math.floor(this.now() / HOUR_MS);
            const count = await this.deps.store.increment(`hour:${hour}`, HOUR_MS / 1000);
            if (count <= settings.logMaxPerHour) {
                this.deps.logger.warn({
                    reason: state.reason,
                    matched: state.matched,
                    country: state.country,
                    region: state.region,
                    source,
                    method: request.method,
                    path: request.path,
                    page: refererPath(headerValue(request.headers.referer)),
                    userId: request.userId ?? null,
                    quietMinutes: settings.logWindowMinutes
                }, `Request from a sanctioned location (${state.matched})`);
            } else if (count === settings.logMaxPerHour + 1) {
                this.deps.logger.warn(
                    { limit: settings.logMaxPerHour },
                    'Sanctioned-location warnings reached the hourly limit; further ones this hour are not logged'
                );
            }
        }
    }

    /**
     * Turn the visitor's address into a source id: a salted hash of its
     * network range, so one visitor rotating addresses inside their range
     * stays one source, and the log never holds an address.
     *
     * @param ip - The visitor address.
     * @returns A 16-character hex id, or `unknown`.
     */
    private sourceOf(ip: string | undefined): string {
        const network = networkOf(ip);
        return network === null
            ? UNKNOWN_SOURCE
            : createHash('sha256').update(`${this.deps.sourceHashSalt}|sanctions-network|${network}`).digest('hex').slice(0, 16);
    }

    /**
     * Log a failure of the monitor itself, at most once per interval, so a
     * database outage does not add one error line per request.
     *
     * @param error - What went wrong.
     */
    private reportFailure(error: unknown): void {
        const now = this.now();
        if (now - this.lastFailureReportedAt >= FAILURE_REPORT_INTERVAL_MS) {
            this.lastFailureReportedAt = now;
            this.deps.logger.error({ error }, 'Sanctions request monitor failed; requests are unaffected');
        }
    }
}
