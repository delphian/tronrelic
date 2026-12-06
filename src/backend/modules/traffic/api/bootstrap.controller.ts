/**
 * @fileoverview Edge/client traffic-event ingestion controller.
 *
 * Two public, identity-free entry points that both resolve the unsigned
 * `tronrelic_tid` / `tronrelic_ref` cookies, attribute to the logged-in account
 * via `req.authSession` when present, and emit one `traffic_events` row:
 *
 * - `POST /api/user/bootstrap` — the first-touch `bootstrap` event. The Next.js
 *   middleware calls it server-to-server when an inbound page request carries no
 *   `tronrelic_tid` cookie, so even cookieless bots and unfurlers are captured.
 * - `POST /api/user/track` — a `page` event. Fired by the client-side
 *   route-change beacon on every navigation (hard + soft), so it captures the
 *   full clickstream of cookie-running visitors — anonymous (tid) and registered
 *   (`user_id`) alike. Bots that do not run JS never reach it, so the `page`
 *   stream is naturally interactive-traffic-only.
 *
 * Neither endpoint mints an identity, touches MongoDB, or reads the legacy
 * `users` collection — Better Auth owns identity, and `req.authSession` already
 * carries the logged-in account id when present.
 */

import type { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import type { IConsentService, ISystemLogService } from '@/types';
import { CONSENT_COOKIE_NAME } from '@/types';
import { TrafficService, buildTrafficEvent, type TrafficEventType } from '../services/traffic.service.js';
import type { IBotRuleMatcher } from '../services/bot-rule-matcher.js';
import type { IFirstTouchStore } from '../services/first-touch-store.js';
import { isContradictedSearchReferrer } from '../services/bot-classifier.js';
import { PAID_CLICK_IDS } from '../services/channel-classifier.js';
import {
    UUID_V4_REGEX,
    resolveTid,
    setTidCookie,
    resolveRef,
    setRefCookie,
    normalizeReferralCode
} from './traffic-cookies.js';

/** Maximum stored length for an `originalReferrer` URL. */
const MAX_REFERRER_LENGTH = 500;

/** Maximum stored length for a sanitized landing path. */
const MAX_PATH_LENGTH = 500;

/**
 * Per-field length caps for UTM dimensions written to `traffic_events`.
 * Bound row size on a publicly-callable endpoint that bypasses the 1 KB
 * middleware body cap when hit directly.
 */
const UTM_FIELD_LIMITS: Record<'source' | 'medium' | 'campaign' | 'term' | 'content', number> = {
    source: 200,
    medium: 200,
    campaign: 500,
    term: 200,
    content: 200
};

/**
 * Truncate a request-supplied string to `max` chars, returning `null` when the
 * input is not a string.
 *
 * @param raw - Untrusted candidate value.
 * @param max - Maximum length.
 * @returns The clamped string, or `null`.
 */
function clampString(raw: unknown, max: number): string | null {
    if (typeof raw !== 'string') {
        return null;
    }
    return raw.slice(0, max);
}

/**
 * Apply per-field UTM truncation. Returns `null` when the input isn't an object
 * so callers preserve the "no UTM" semantics `buildTrafficEvent` collapses into
 * all-null columns.
 *
 * @param raw - Untrusted UTM object.
 * @returns The clamped UTM fields, or `null`.
 */
function clampUtm(raw: unknown): {
    source: string | null;
    medium: string | null;
    campaign: string | null;
    term: string | null;
    content: string | null;
} | null {
    if (!raw || typeof raw !== 'object') {
        return null;
    }
    const r = raw as Record<string, unknown>;
    return {
        source: clampString(r.source, UTM_FIELD_LIMITS.source),
        medium: clampString(r.medium, UTM_FIELD_LIMITS.medium),
        campaign: clampString(r.campaign, UTM_FIELD_LIMITS.campaign),
        term: clampString(r.term, UTM_FIELD_LIMITS.term),
        content: clampString(r.content, UTM_FIELD_LIMITS.content)
    };
}

/**
 * Sanitize a URL path for storage: require a leading `/`, strip query string
 * and hash, and truncate.
 *
 * @param raw - Raw path string from the request body.
 * @returns Sanitized path, or `undefined` if invalid.
 */
function sanitizePath(raw: unknown): string | undefined {
    if (typeof raw !== 'string') {
        return undefined;
    }
    let path = raw.trim();
    if (!path.startsWith('/')) {
        return undefined;
    }
    const qIdx = path.indexOf('?');
    if (qIdx !== -1) {
        path = path.slice(0, qIdx);
    }
    const hIdx = path.indexOf('#');
    if (hIdx !== -1) {
        path = path.slice(0, hIdx);
    }
    return path.slice(0, MAX_PATH_LENGTH) || undefined;
}

/**
 * Controller for the slim analytics bootstrap endpoint.
 */
export class BootstrapController {
    /**
     * @param trafficService - Sink for the emitted `traffic_events` row.
     * @param botRules - The operator's active bot rules, passed to every event
     *   so automated traffic the built-in classifier misses is labeled.
     * @param firstTouch - Short-lived memory of each cookie's page load, so a
     *   rule can compare a JavaScript report's network with the page load's
     *   and the classifier can carry a forged search referrer over to the
     *   report. The module shares one store with the goal recorder.
     * @param consent - The consent module's rule, asked on every page event so
     *   a visitor in a consent region who has not allowed analytics never gets
     *   a `tronrelic_tid` cookie from this endpoint.
     * @param logger - Traffic-module child logger.
     */
    constructor(
        private readonly trafficService: TrafficService,
        private readonly botRules: IBotRuleMatcher,
        private readonly firstTouch: IFirstTouchStore,
        private readonly consent: IConsentService,
        private readonly logger: ISystemLogService
    ) {}

    /**
     * POST /api/user/bootstrap
     *
     * Record the first-touch `bootstrap` event. See {@link record}.
     *
     * @param req - Express request (cookie-parser populated; may carry a
     *   middleware-forwarded body and `?ref=`).
     * @param res - Express response.
     * @returns Resolves once the response has been written.
     */
    async bootstrap(req: Request, res: Response): Promise<void> {
        return this.record('bootstrap', req, res);
    }

    /**
     * POST /api/user/track
     *
     * Record a `page` event for the client-side route-change beacon. Same
     * resolution path as {@link bootstrap} — the only difference is the event
     * type, so the full clickstream and the first-touch row share one shape and
     * one attribution rule.
     *
     * Unlike the bootstrap route, this one is called by the visitor's browser,
     * and it mints the `tronrelic_tid` cookie when the browser has none. So it
     * first asks the consent module whether the visitor allowed analytics, and
     * when they have not it records nothing and sets no cookie. The browser
     * normally sends those page views to the consent module's anonymous
     * counter instead; this check covers a browser still running an older
     * bundle. If the consent check itself fails, nothing is recorded, because
     * setting a cookie without consent is the worse mistake.
     *
     * @param req - Express request carrying the beaconed `landingPath` body.
     * @param res - Express response.
     * @returns Resolves once the response has been written.
     */
    async page(req: Request, res: Response): Promise<void> {
        let allowed = false;
        try {
            const country = req.headers['cf-ipcountry'];
            const state = await this.consent.resolveRequest(
                Array.isArray(country) ? country[0] : country,
                req.cookies?.[CONSENT_COOKIE_NAME]
            );
            allowed = state.analytics;
        } catch (error) {
            this.logger.error({ error }, 'Failed to resolve analytics consent; page event not recorded');
        }
        if (allowed) {
            await this.record('page', req, res);
        } else {
            res.json({ success: true, recorded: false });
        }
    }

    /**
     * Resolve/mint the traffic id and first-touch referral code, emit one
     * ClickHouse event of `eventType` keyed on the tid (attributed to the Better
     * Auth account when logged in), and return `{ success: true }`. No identity
     * mint, no MongoDB.
     *
     * A page load's network, country, address hash, and whether it forged a
     * search referrer are remembered under its tid, and a page report recalls
     * them. A bot rule can then test whether the two came from different
     * networks, and the classifier can label the report `scanner` when the
     * page load forged its referrer from the same address. Both steps are
     * in-memory and never block.
     *
     * An event carrying an account also tells the traffic service which
     * browser that account is using, so a browser logging in as an ignored
     * account drops out of the dashboard figures from its first logged-in
     * event instead of at the next ignore-list refresh. That step is
     * in-memory too.
     *
     * @param eventType - `'bootstrap'` (first touch) or `'page'` (navigation).
     * @param req - Express request.
     * @param res - Express response.
     * @returns Resolves once the response has been written.
     */
    private async record(eventType: TrafficEventType, req: Request, res: Response): Promise<void> {
        try {
            const { tid, referralCode } = this.resolveTrafficCookies(req, res);
            const now = Date.now();
            const userId = req.authSession?.user?.id ?? null;
            this.trafficService.noteIgnoredLogin({ userId, tid });

            const event = buildTrafficEvent(eventType, tid, req, {
                ...this.extractEventInputs(req),
                userId,
                referralCode,
                botRules: this.botRules,
                firstTouch: eventType === 'page' ? this.firstTouch.recall(tid, now) : null
            });
            if (eventType === 'bootstrap') {
                this.firstTouch.remember(tid, {
                    asn: event.asn,
                    country: event.country,
                    ipHash: event.ip_hash,
                    forgedSearchReferrer: isContradictedSearchReferrer(event.referer, event.sec_fetch_site),
                    at: now
                });
            }

            // Fire-and-forget — never blocks the response, never throws into the
            // request path. No-ops silently when ClickHouse is unconfigured.
            this.trafficService.recordEvent(event);

            res.json({ success: true });
        } catch (error) {
            this.logger.error({ error, eventType }, 'Failed to record analytics traffic event');
            res.status(500).json({
                error: 'Failed to record',
                message: error instanceof Error ? error.message : 'Unknown error'
            });
        }

        return;
    }

    /**
     * Pull `landingPath`, `utm`, `originalReferrer`, `clickId`, and the
     * `automated` flag from the request body and apply storage caps so a
     * hand-rolled direct caller cannot inflate the ClickHouse row. Shared by
     * the bootstrap and page-event paths.
     *
     * @param req - Express request carrying the (optionally middleware-forwarded) body.
     * @returns The capped, sanitized event-builder inputs.
     */
    private extractEventInputs(req: Request): {
        landingPath?: string;
        utm?: NonNullable<ReturnType<typeof clampUtm>>;
        originalReferrer?: string | null;
        clickId?: string | null;
        automated?: boolean;
    } {
        const body = (req.body ?? {}) as Record<string, unknown>;
        const result: {
            landingPath?: string;
            utm?: NonNullable<ReturnType<typeof clampUtm>>;
            originalReferrer?: string | null;
            clickId?: string | null;
            automated?: boolean;
        } = {};

        const landingPath = sanitizePath(body.landingPath);
        if (landingPath) {
            result.landingPath = landingPath;
        }
        const originalReferrer = clampString(body.originalReferrer, MAX_REFERRER_LENGTH);
        if (originalReferrer !== null) {
            result.originalReferrer = originalReferrer;
        }
        const utm = clampUtm(body.utm);
        if (utm) {
            result.utm = utm;
        }
        // Ad-network click-ID *name* forwarded by the middleware (never the
        // value). Allow-list validated so this public endpoint cannot be used
        // to persist arbitrary strings.
        if (typeof body.clickId === 'string' && PAID_CLICK_IDS.has(body.clickId.toLowerCase())) {
            result.clickId = body.clickId.toLowerCase();
        }
        // `navigator.webdriver` as reported by the page beacon. Only a strict
        // boolean true counts, so a malformed body cannot mislabel a row.
        if (body.automated === true) {
            result.automated = true;
        }
        return result;
    }

    /**
     * Resolve the analytics traffic id (`tronrelic_tid`) and first-touch
     * referral code (`tronrelic_ref`), minting and persisting cookies as needed.
     *
     * **tid.** Prefer a forwarded body value (the Next.js middleware mints it on
     * the SSR-first path), then the existing cookie, else mint a fresh UUID.
     * Re-issue the cookie only when the value did not already arrive as a valid
     * cookie.
     *
     * **ref.** First-touch wins: capture an inbound `?ref=` / body `ref` only
     * when no referral cookie is set yet; an existing cookie is never overwritten.
     *
     * @param req - Express request.
     * @param res - Express response the cookies are written to.
     * @returns The resolved `tid` and `referralCode` (or `null`).
     */
    private resolveTrafficCookies(req: Request, res: Response): { tid: string; referralCode: string | null } {
        const body = (req.body ?? {}) as Record<string, unknown>;

        const cookieTid = resolveTid(req);
        const bodyTid = typeof body.tid === 'string' && UUID_V4_REGEX.test(body.tid) ? body.tid : null;
        const tid = bodyTid ?? cookieTid ?? randomUUID();
        if (tid !== cookieTid) {
            setTidCookie(res, tid);
        }

        const existingRef = resolveRef(req);
        const inboundRef =
            normalizeReferralCode(body.ref) ??
            normalizeReferralCode((req.query as Record<string, unknown> | undefined)?.ref);
        let referralCode = existingRef;
        if (!existingRef && inboundRef) {
            referralCode = inboundRef;
            setRefCookie(res, inboundRef);
        }

        return { tid, referralCode };
    }
}
