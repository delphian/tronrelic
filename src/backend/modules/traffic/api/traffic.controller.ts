/**
 * Admin controller for ClickHouse `traffic_events` reads and the analytics
 * dashboard at `/system/traffic`.
 *
 * Backs two route groups, both mounted behind `requireAdmin`:
 * - `/api/admin/users/traffic/*` — raw traffic aggregates (bot class, paths,
 *   countries, bot_other UA samples) plus per-user history.
 * - `/api/admin/users/analytics/*` — the dashboard panels over `traffic_events`,
 *   plus a BA-derived account/wallet overview and the Google Search Console
 *   integration.
 *
 * The controller is not auth-aware; the parent router applies `requireAdmin`.
 * Account/wallet reads resolve `IAccountDirectoryService` / `IWalletService`
 * from the service registry at request time (the identity module registers
 * them in its `run()`), so the controller never imports identity internals.
 */

import type { Request, Response } from 'express';
import type { IAiToolRegistry, IServiceRegistry, IAccountDirectoryService, IWalletService, ISystemLogService, PageFlowScope } from '@/types';
import { MAX_PAGE_FLOW_PATH_LENGTH, PAGE_FLOW_SCOPES, normalizePageFlowPath } from '@/types';
import type { TrafficService } from '../services/traffic.service.js';
import { composeConversionFunnel, resolveAnalyticsRange } from '../services/traffic.service.js';
import type { GscService } from '../services/gsc.service.js';
import type { GscGranularity } from '../services/IGscArchive.js';
import type { GscWindowRequest } from '../services/GscWindowRequest.js';
import { parseGscDayRange } from '../services/parseGscDay.js';
import type { IgnoredUsersService } from '../services/ignored-users.service.js';
import { isValidGoalName, isValidGoalPropertyKey } from '../services/validateTrafficGoal.js';
import { listOwnAiTools } from '../ai-tools.js';
import { parsePositiveInt, parseNonNegativeInt } from '../../../api/query-params.js';

/** Max account matches returned by the ignore-list account search. */
const ACCOUNT_SEARCH_LIMIT = 10;

/** Better Auth user ids are 24-char hex ObjectId strings; used to route search by id vs email. */
const BA_USER_ID_PATTERN = /^[0-9a-f]{24}$/i;

/** Hard upper bounds on user-supplied query params. Keeps ClickHouse query cost predictable. */
const MAX_SINCE_HOURS = 720; // 30 days
const MAX_LIMIT = 200;
const MAX_HISTORY_LIMIT = 200;

/**
 * Ceiling on a GSC `periodHours` window: ten years. The archive keeps every
 * fetched day, so this only stops a nonsense value, not a real request.
 */
const MAX_GSC_PERIOD_HOURS = 24 * 3660;

/** Bucket sizes the GSC trend accepts. */
const GSC_GRANULARITIES: readonly GscGranularity[] = ['day', 'week', 'month'];

/**
 * Read the window a GSC request asks for from its query string.
 *
 * `startDate`+`endDate` (YYYY-MM-DD, both required together) is an exact
 * range and wins over the rest; `period=all` is every archived day;
 * otherwise `periodHours` is the latest span of delivered data, 168 by
 * default. A malformed range is reported rather than replaced by a default,
 * so a caller never mistakes another window's figures for the one it asked for.
 *
 * @param query - The request's query string.
 * @returns The window, or the reason the request is invalid.
 */
function parseGscWindow(query: Request['query']): { window: GscWindowRequest } | { error: string } {
    let result: { window: GscWindowRequest } | { error: string };
    if (query.startDate !== undefined || query.endDate !== undefined) {
        try {
            const range = parseGscDayRange(query.startDate, query.endDate);
            result = { window: { kind: 'range', ...range } };
        } catch (error) {
            result = { error: error instanceof Error ? error.message : 'Invalid date range' };
        }
    } else if (query.period === 'all') {
        result = { window: { kind: 'all' } };
    } else {
        result = { window: { kind: 'period', hours: parsePositiveInt(query.periodHours, 168, MAX_GSC_PERIOD_HOURS) } };
    }
    return result;
}

/**
 * Allow-list for the `botClass` query param on per-bot-class reads. Mirrors
 * the `BotClass` union in `services/bot-classifier.ts` plus the synthetic
 * `'unclassified'` bucket the time-series read folds NULL rows into, minus
 * `'human'` — these reads back the Crawlers tab, which is a bot-visibility
 * surface and deliberately serves no human traffic (the trend query excludes
 * it too). The service binds the value as a query parameter, but rejecting
 * unknown values here keeps the API surface self-documenting and 400s typos
 * early.
 */
const KNOWN_BOT_CLASSES = new Set([
    'search_engine',
    'ai_crawler',
    'social_unfurler',
    'uptime_probe',
    'scanner',
    'bot_other',
    'unclassified'
]);

/**
 * Parse the optional `bots` query param on the visitor-analytics reads.
 *
 * `bots=exclude` restricts counts to human-classified rows (legacy NULL
 * rows kept); anything else — including the param's absence — keeps the
 * historical include-everything behavior so existing consumers see no
 * change unless they opt in.
 */
function parseExcludeBots(value: unknown): boolean {
    return value === 'exclude';
}

/**
 * Controller for the traffic-events and analytics admin surfaces.
 */
export class TrafficController {
    constructor(
        private readonly trafficService: TrafficService,
        private readonly gscService: GscService,
        private readonly ignoredUsersService: IgnoredUsersService,
        private readonly serviceRegistry: IServiceRegistry,
        private readonly logger: ISystemLogService
    ) { }

    /**
     * Push the persisted ignore list into TrafficService's cache so the
     * always-on exclusion reflects the latest add/remove without a per-query
     * Mongo read. Called after every mutation; failures are logged, not thrown,
     * because the Mongo write already succeeded — the cache re-syncs on next
     * boot regardless.
     */
    private async refreshIgnoredUsersCache(): Promise<void> {
        try {
            await this.trafficService.setIgnoredUserIds(await this.ignoredUsersService.getIds());
        } catch (error) {
            this.logger.error({ err: error }, 'Failed to refresh ignored-users cache');
        }
    }

    // ────────────────────────────────────────────────────────────────────────
    // Raw traffic aggregates (/api/admin/users/traffic/*)
    // ────────────────────────────────────────────────────────────────────────

    /**
     * GET /api/admin/users/traffic/summary?sinceHours=24
     * Row counts grouped by `bot_class` plus the total.
     */
    async getSummary(req: Request, res: Response): Promise<void> {
        const sinceHours = parsePositiveInt(req.query.sinceHours, 24, MAX_SINCE_HOURS);
        try {
            const buckets = await this.trafficService.getBotClassBreakdown({ sinceHours, limit: MAX_LIMIT });
            const total = buckets.reduce((sum, b) => sum + b.count, 0);
            res.json({ sinceHours, total, buckets, clickhouseEnabled: this.trafficService.isEnabled() });
        } catch (error) {
            this.logger.error({ err: error }, 'Failed to fetch traffic summary');
            res.status(500).json({ error: 'InternalError', message: 'Failed to fetch summary' });
        }
    }

    /**
     * GET /api/admin/users/traffic/top-paths?sinceHours=24&limit=20
     * Most-hit landing paths over the lookback window.
     */
    async getTopPaths(req: Request, res: Response): Promise<void> {
        const sinceHours = parsePositiveInt(req.query.sinceHours, 24, MAX_SINCE_HOURS);
        const limit = parsePositiveInt(req.query.limit, 20, MAX_LIMIT);
        try {
            const buckets = await this.trafficService.getTopPaths({ sinceHours, limit });
            res.json({ sinceHours, limit, buckets });
        } catch (error) {
            this.logger.error({ err: error }, 'Failed to fetch top paths');
            res.status(500).json({ error: 'InternalError', message: 'Failed to fetch top paths' });
        }
    }

    /**
     * GET /api/admin/users/traffic/top-countries?sinceHours=24&limit=20
     * Most-active countries (ISO-3166 alpha-2) over the lookback window.
     */
    async getTopCountries(req: Request, res: Response): Promise<void> {
        const sinceHours = parsePositiveInt(req.query.sinceHours, 24, MAX_SINCE_HOURS);
        const limit = parsePositiveInt(req.query.limit, 20, MAX_LIMIT);
        try {
            const buckets = await this.trafficService.getTopCountries({ sinceHours, limit });
            res.json({ sinceHours, limit, buckets });
        } catch (error) {
            this.logger.error({ err: error }, 'Failed to fetch top countries');
            res.status(500).json({ error: 'InternalError', message: 'Failed to fetch top countries' });
        }
    }

    /**
     * GET /api/admin/users/traffic/bot-other-samples?sinceHours=24&limit=20
     * Most-frequent UAs in the `bot_other` bucket (classifier-gap feedback).
     */
    async getBotOtherSamples(req: Request, res: Response): Promise<void> {
        const sinceHours = parsePositiveInt(req.query.sinceHours, 24, MAX_SINCE_HOURS);
        const limit = parsePositiveInt(req.query.limit, 20, MAX_LIMIT);
        try {
            const buckets = await this.trafficService.getBotOtherUserAgents({ sinceHours, limit });
            res.json({ sinceHours, limit, buckets });
        } catch (error) {
            this.logger.error({ err: error }, 'Failed to fetch bot_other UA samples');
            res.status(500).json({ error: 'InternalError', message: 'Failed to fetch UA samples' });
        }
    }

    /**
     * GET /api/admin/users/traffic/bot-trend?sinceHours=168
     * Daily row counts per `bot_class` — the crawler-trend chart. Defaults to
     * a 7-day window because a single day rarely shows a trend.
     */
    async getBotTrend(req: Request, res: Response): Promise<void> {
        const sinceHours = parsePositiveInt(req.query.sinceHours, 168, MAX_SINCE_HOURS);
        try {
            const points = await this.trafficService.getBotClassTimeSeries({ sinceHours });
            res.json({ sinceHours, points, clickhouseEnabled: this.trafficService.isEnabled() });
        } catch (error) {
            this.logger.error({ err: error }, 'Failed to fetch bot trend');
            res.status(500).json({ error: 'InternalError', message: 'Failed to fetch bot trend' });
        }
    }

    /**
     * GET /api/admin/users/traffic/bot-paths?botClass=ai_crawler&sinceHours=168&limit=20
     * Top paths hit by one bot class — "which pages do AI crawlers fetch".
     */
    async getBotPaths(req: Request, res: Response): Promise<void> {
        const botClass = typeof req.query.botClass === 'string' ? req.query.botClass : '';
        if (!KNOWN_BOT_CLASSES.has(botClass)) {
            res.status(400).json({
                error: 'ValidationError',
                message: `botClass must be one of: ${Array.from(KNOWN_BOT_CLASSES).join(', ')}`
            });
            return;
        }

        const sinceHours = parsePositiveInt(req.query.sinceHours, 168, MAX_SINCE_HOURS);
        const limit = parsePositiveInt(req.query.limit, 20, MAX_LIMIT);
        try {
            const buckets = await this.trafficService.getPathsByBotClass(botClass, { sinceHours, limit });
            res.json({ botClass, sinceHours, limit, buckets, clickhouseEnabled: this.trafficService.isEnabled() });
        } catch (error) {
            this.logger.error({ err: error, botClass }, 'Failed to fetch per-bot-class paths');
            res.status(500).json({ error: 'InternalError', message: 'Failed to fetch per-bot-class paths' });
        }
    }

    /**
     * GET /api/admin/users/:id/traffic-history?limit=50
     * The candidate UUID's traffic events oldest-first. Does not require a
     * matching Mongo `users` row.
     */
    async getUserHistory(req: Request, res: Response): Promise<void> {
        const userId = req.params.id;
        const limit = parsePositiveInt(req.query.limit, 50, MAX_HISTORY_LIMIT);
        try {
            const events = await this.trafficService.getEventsForUser(userId, { limit });
            res.json({ userId, limit, events, clickhouseEnabled: this.trafficService.isEnabled() });
        } catch (error) {
            this.logger.error({ err: error, userId }, 'Failed to fetch user traffic history');
            res.status(500).json({ error: 'InternalError', message: 'Failed to fetch traffic history' });
        }
    }

    // ────────────────────────────────────────────────────────────────────────
    // Analytics dashboard (/api/admin/users/analytics/*)
    // ────────────────────────────────────────────────────────────────────────

    /**
     * GET /api/admin/users/analytics/overview-trend?period=&bots=exclude
     * Unified dashboard headline: current/previous-window KPIs plus the
     * zero-filled visitors/pageviews series (hourly ≤ 48h, daily otherwise).
     */
    async getOverviewTrend(req: Request, res: Response): Promise<void> {
        const range = resolveAnalyticsRange(req.query);
        const excludeBots = parseExcludeBots(req.query.bots);
        try {
            res.json(await this.trafficService.getOverviewTrend(range, excludeBots));
        } catch (error) {
            this.logger.error({ err: error }, 'Failed to fetch overview trend');
            res.status(500).json({ error: 'InternalError', message: 'Failed to fetch overview trend' });
        }
    }

    /**
     * GET /api/admin/users/analytics/live?bots=exclude
     * Distinct visitors active in the last five minutes.
     */
    async getLiveVisitors(req: Request, res: Response): Promise<void> {
        const excludeBots = parseExcludeBots(req.query.bots);
        try {
            const visitors = await this.trafficService.getLiveVisitorCount(excludeBots);
            res.json({ visitors, windowMinutes: 5, clickhouseEnabled: this.trafficService.isEnabled() });
        } catch (error) {
            this.logger.error({ err: error }, 'Failed to fetch live visitors');
            res.status(500).json({ error: 'InternalError', message: 'Failed to fetch live visitors' });
        }
    }

    /**
     * GET /api/admin/users/analytics/daily-visitors?bots=exclude
     * Distinct analytics visitors (tids) per day.
     */
    async getDailyVisitors(req: Request, res: Response): Promise<void> {
        const range = resolveAnalyticsRange(req.query);
        const excludeBots = parseExcludeBots(req.query.bots);
        try {
            res.json({ data: await this.trafficService.getDailyVisitors(range, excludeBots) });
        } catch (error) {
            this.logger.error({ err: error }, 'Failed to fetch daily visitors');
            res.status(500).json({ error: 'InternalError', message: 'Failed to fetch daily visitors' });
        }
    }

    /**
     * GET /api/admin/users/analytics/traffic-sources?bots=exclude
     * Referrer-domain breakdown.
     */
    async getTrafficSources(req: Request, res: Response): Promise<void> {
        const range = resolveAnalyticsRange(req.query);
        const excludeBots = parseExcludeBots(req.query.bots);
        try {
            res.json({ data: await this.trafficService.getTrafficSources(range, excludeBots) });
        } catch (error) {
            this.logger.error({ err: error }, 'Failed to fetch traffic sources');
            res.status(500).json({ error: 'InternalError', message: 'Failed to fetch traffic sources' });
        }
    }

    /**
     * GET /api/admin/users/analytics/new-users?period=&limit=&skip=&bots=exclude
     * Visitors whose global first-seen falls within the window, newest first.
     * Returns `{ visitors, total }` unwrapped — the client types this as
     * `{ visitors: IVisitorOrigin[]; total }` and reads it directly.
     */
    async getNewUsers(req: Request, res: Response): Promise<void> {
        const range = resolveAnalyticsRange(req.query);
        const limit = parsePositiveInt(req.query.limit, 50, MAX_LIMIT);
        const skip = parseNonNegativeInt(req.query.skip, 0);
        const excludeBots = parseExcludeBots(req.query.bots);
        try {
            res.json(await this.trafficService.getNewVisitors(range, limit, skip, excludeBots));
        } catch (error) {
            this.logger.error({ err: error }, 'Failed to fetch new users');
            res.status(500).json({ error: 'InternalError', message: 'Failed to fetch new users' });
        }
    }

    /**
     * GET /api/admin/users/analytics/flagged-subnets?period=&limit=
     * Source networks whose in-window request volume flags them as possible
     * automated traffic. An annotation surface only — never used to exclude
     * visitors (busy shared networks legitimately concentrate real people), so
     * it takes no `bots` param. Returns `{ data }` with the flagged networks.
     */
    async getFlaggedSubnets(req: Request, res: Response): Promise<void> {
        const range = resolveAnalyticsRange(req.query);
        const limit = parsePositiveInt(req.query.limit, 20, MAX_LIMIT);
        try {
            res.json({ data: await this.trafficService.getHighVolumeSubnets(range, limit) });
        } catch (error) {
            this.logger.error({ err: error }, 'Failed to fetch flagged subnets');
            res.status(500).json({ error: 'InternalError', message: 'Failed to fetch flagged subnets' });
        }
    }

    /**
     * GET /api/admin/users/analytics/visitors?period=&limit=&skip=&bots=exclude&accountId=
     * The unified Visitors table: one row per in-window visitor (tid) with
     * first-touch acquisition, in-window behaviour, `isNew`, and `accountId`.
     * The optional `accountId` narrows the table to one account's tids.
     * Returns `{ rows, total }` unwrapped — the client reads it directly.
     */
    async getVisitors(req: Request, res: Response): Promise<void> {
        const range = resolveAnalyticsRange(req.query);
        const limit = parsePositiveInt(req.query.limit, 50, MAX_LIMIT);
        const skip = parseNonNegativeInt(req.query.skip, 0);
        const excludeBots = parseExcludeBots(req.query.bots);
        const accountId = typeof req.query.accountId === 'string' && req.query.accountId ? req.query.accountId : undefined;
        try {
            res.json(await this.trafficService.getVisitors(range, limit, skip, excludeBots, accountId));
        } catch (error) {
            this.logger.error({ err: error }, 'Failed to fetch visitors');
            res.status(500).json({ error: 'InternalError', message: 'Failed to fetch visitors' });
        }
    }

    /**
     * GET /api/admin/users/analytics/page-hits?subject=tid|user&id=&period=&limit=
     * The ordered page-hit clickstream for one subject — every page the tid or
     * account hit in the window, newest first.
     */
    async getPageHits(req: Request, res: Response): Promise<void> {
        const rawSubject = req.query.subject;
        const subject = rawSubject === 'user' ? 'user' : rawSubject === 'tid' ? 'tid' : null;
        const id = typeof req.query.id === 'string' ? req.query.id : '';
        if (!subject || !id) {
            res.status(400).json({ error: 'ValidationError', message: "subject ('tid'|'user') and id are required" });
            return;
        }
        const range = resolveAnalyticsRange(req.query);
        const limit = parsePositiveInt(req.query.limit, MAX_HISTORY_LIMIT, MAX_HISTORY_LIMIT);
        try {
            res.json({ data: await this.trafficService.getPageHits(subject, id, range, limit) });
        } catch (error) {
            this.logger.error({ err: error }, 'Failed to fetch page hits');
            res.status(500).json({ error: 'InternalError', message: 'Failed to fetch page hits' });
        }
    }

    /**
     * GET /api/admin/users/analytics/traffic-source-details?source=&period=&bots=exclude
     * Drill-down breakdown for one referrer source. Returns the
     * `ITrafficSourceDetails` shape unwrapped — the client reads it directly.
     */
    async getTrafficSourceDetails(req: Request, res: Response): Promise<void> {
        const source = typeof req.query.source === 'string' ? req.query.source : '';
        if (!source) {
            res.status(400).json({ error: 'ValidationError', message: 'source query parameter is required' });
            return;
        }
        const range = resolveAnalyticsRange(req.query);
        const excludeBots = parseExcludeBots(req.query.bots);
        try {
            res.json(await this.trafficService.getTrafficSourceDetails(range, source, excludeBots));
        } catch (error) {
            this.logger.error({ err: error }, 'Failed to fetch traffic source details');
            res.status(500).json({ error: 'InternalError', message: 'Failed to fetch traffic source details' });
        }
    }

    /**
     * GET /api/admin/users/analytics/goals?period=&bots=exclude&limit=
     *
     * Every goal reached in the window with its events, visitors, anonymous
     * events, and the property keys it carries, so the Goals tab can list the
     * goals and offer each one's properties for a breakdown.
     *
     * @param req - Query carries the window, `bots`, and `limit`.
     * @param res - Responds `{ data: ITrafficGoalSummaryRow[] }`.
     */
    async getGoals(req: Request, res: Response): Promise<void> {
        const range = resolveAnalyticsRange(req.query);
        const excludeBots = parseExcludeBots(req.query.bots);
        const limit = parsePositiveInt(req.query.limit, 50, MAX_LIMIT);
        try {
            res.json({ data: await this.trafficService.getGoalSummary(range, excludeBots, limit) });
        } catch (error) {
            this.logger.error({ err: error }, 'Failed to fetch goal summary');
            res.status(500).json({ error: 'InternalError', message: 'Failed to fetch goal summary' });
        }
    }

    /**
     * GET /api/admin/users/analytics/goals/properties?goal=&key=&period=&bots=exclude&limit=
     *
     * One goal broken down by the values of one property. Both names are
     * checked against the recording rules first, so a typo answers 400 rather
     * than an empty table that reads as "nobody did this".
     *
     * @param req - Query carries `goal`, `key`, the window, `bots`, and `limit`.
     * @param res - Responds `{ data: ITrafficGoalPropertyBucket[] }`.
     */
    async getGoalProperties(req: Request, res: Response): Promise<void> {
        const goal = req.query.goal;
        const key = req.query.key;
        if (!isValidGoalName(goal)) {
            res.status(400).json({ error: 'ValidationError', message: 'goal must be an <owner>:<action> goal name' });
        } else if (!isValidGoalPropertyKey(key)) {
            res.status(400).json({ error: 'ValidationError', message: 'key must be a goal property key' });
        } else {
            const range = resolveAnalyticsRange(req.query);
            const excludeBots = parseExcludeBots(req.query.bots);
            const limit = parsePositiveInt(req.query.limit, 20, MAX_LIMIT);
            try {
                res.json({ data: await this.trafficService.getGoalPropertyBreakdown(range, goal, key, excludeBots, limit) });
            } catch (error) {
                this.logger.error({ err: error }, 'Failed to fetch goal property breakdown');
                res.status(500).json({ error: 'InternalError', message: 'Failed to fetch goal property breakdown' });
            }
        }
    }

    /**
     * GET /api/admin/users/analytics/goals/trend?goal=&period=&bots=exclude
     *
     * One goal's events and visitors per hour or per day across the window,
     * for the Goals tab's chart of the selected goal. The goal name is checked
     * against the recording rules first, so a typo answers 400 rather than a
     * flat chart that reads as "nobody did this".
     *
     * @param req - Query carries `goal`, the window, and `bots`.
     * @param res - Responds `{ data: ITrafficGoalTrend }`.
     */
    async getGoalTrend(req: Request, res: Response): Promise<void> {
        const goal = req.query.goal;
        if (!isValidGoalName(goal)) {
            res.status(400).json({ error: 'ValidationError', message: 'goal must be an <owner>:<action> goal name' });
        } else {
            const range = resolveAnalyticsRange(req.query);
            const excludeBots = parseExcludeBots(req.query.bots);
            try {
                res.json({ data: await this.trafficService.getGoalTrend(range, goal, excludeBots) });
            } catch (error) {
                this.logger.error({ err: error }, 'Failed to fetch goal trend');
                res.status(500).json({ error: 'InternalError', message: 'Failed to fetch goal trend' });
            }
        }
    }

    /**
     * GET /api/admin/users/analytics/goals/attribution?goal=&by=source|landing-page&period=&bots=exclude&limit=
     *
     * One goal attributed to the session it happened in, by that session's
     * source or landing page, with explicit buckets for goals that have no
     * session to credit.
     *
     * @param req - Query carries `goal`, `by`, the window, `bots`, and `limit`.
     * @param res - Responds `{ data: ITrafficGoalAttributionBucket[] }`.
     */
    async getGoalAttribution(req: Request, res: Response): Promise<void> {
        const goal = req.query.goal;
        const by = req.query.by ?? 'source';
        if (!isValidGoalName(goal)) {
            res.status(400).json({ error: 'ValidationError', message: 'goal must be an <owner>:<action> goal name' });
        } else if (by !== 'source' && by !== 'landing-page') {
            res.status(400).json({ error: 'ValidationError', message: 'by must be "source" or "landing-page"' });
        } else {
            const range = resolveAnalyticsRange(req.query);
            const excludeBots = parseExcludeBots(req.query.bots);
            const limit = parsePositiveInt(req.query.limit, 20, MAX_LIMIT);
            try {
                res.json({ data: await this.trafficService.getGoalAttribution(range, goal, by, excludeBots, limit) });
            } catch (error) {
                this.logger.error({ err: error }, 'Failed to fetch goal attribution');
                res.status(500).json({ error: 'InternalError', message: 'Failed to fetch goal attribution' });
            }
        }
    }

    /**
     * GET /api/admin/users/analytics/page-flow?path=&scope=entry|any&period=&bots=exclude&limit=
     *
     * Where the visits that viewed one page went next, every page they reached
     * later, how many left without viewing another page, and the goals they
     * reached afterwards. Backs the Page flow panel on the Analytics tab.
     *
     * The path goes through `normalizePageFlowPath`, the same rule the AI tool
     * uses, and a value that cannot name a stored path answers 400 rather than
     * an empty result that reads as "nobody viewed that page".
     *
     * @param req - Query carries `path`, `scope` (default `entry`), the window, `bots`, and `limit`.
     * @param res - Responds `{ data: IPageFlow }`.
     */
    async getPageFlow(req: Request, res: Response): Promise<void> {
        const path = normalizePageFlowPath(req.query.path);
        const scope = req.query.scope ?? 'entry';
        if (path === null) {
            res.status(400).json({
                error: 'ValidationError',
                message: `path must start with "/" and be at most ${MAX_PAGE_FLOW_PATH_LENGTH} characters`
            });
        } else if (!PAGE_FLOW_SCOPES.includes(scope as PageFlowScope)) {
            res.status(400).json({ error: 'ValidationError', message: `scope must be one of: ${PAGE_FLOW_SCOPES.join(', ')}` });
        } else {
            const range = resolveAnalyticsRange(req.query);
            const excludeBots = parseExcludeBots(req.query.bots);
            const limit = parsePositiveInt(req.query.limit, 20, MAX_LIMIT);
            try {
                res.json({ data: await this.trafficService.getPageFlow(range, path, scope as PageFlowScope, excludeBots, limit) });
            } catch (error) {
                this.logger.error({ err: error }, 'Failed to fetch page flow');
                res.status(500).json({ error: 'InternalError', message: 'Failed to fetch page flow' });
            }
        }
    }

    /**
     * GET /api/admin/users/analytics/top-landing-pages?limit=&bots=exclude
     * Top landing paths by distinct visitors.
     */
    async getTopLandingPages(req: Request, res: Response): Promise<void> {
        const range = resolveAnalyticsRange(req.query);
        const limit = parsePositiveInt(req.query.limit, 20, MAX_LIMIT);
        const excludeBots = parseExcludeBots(req.query.bots);
        try {
            res.json({ data: await this.trafficService.getTopLandingPages(range, limit, excludeBots) });
        } catch (error) {
            this.logger.error({ err: error }, 'Failed to fetch top landing pages');
            res.status(500).json({ error: 'InternalError', message: 'Failed to fetch top landing pages' });
        }
    }

    /**
     * GET /api/admin/users/analytics/geo-distribution?limit=&bots=exclude
     * Country distribution (ISO-3166 alpha-2).
     */
    async getGeoDistribution(req: Request, res: Response): Promise<void> {
        const range = resolveAnalyticsRange(req.query);
        const limit = parsePositiveInt(req.query.limit, 30, MAX_LIMIT);
        const excludeBots = parseExcludeBots(req.query.bots);
        try {
            res.json({ data: await this.trafficService.getGeoDistribution(range, limit, excludeBots) });
        } catch (error) {
            this.logger.error({ err: error }, 'Failed to fetch geo distribution');
            res.status(500).json({ error: 'InternalError', message: 'Failed to fetch geo distribution' });
        }
    }

    /**
     * GET /api/admin/users/analytics/device-breakdown?bots=exclude
     * Device-category breakdown.
     */
    async getDeviceBreakdown(req: Request, res: Response): Promise<void> {
        const range = resolveAnalyticsRange(req.query);
        const excludeBots = parseExcludeBots(req.query.bots);
        try {
            res.json({ data: await this.trafficService.getDeviceBreakdown(range, excludeBots) });
        } catch (error) {
            this.logger.error({ err: error }, 'Failed to fetch device breakdown');
            res.status(500).json({ error: 'InternalError', message: 'Failed to fetch device breakdown' });
        }
    }

    /**
     * GET /api/admin/users/analytics/retention?bots=exclude
     * New-vs-returning visitors per day.
     */
    async getRetention(req: Request, res: Response): Promise<void> {
        const range = resolveAnalyticsRange(req.query);
        const excludeBots = parseExcludeBots(req.query.bots);
        try {
            res.json({ data: await this.trafficService.getRetention(range, excludeBots) });
        } catch (error) {
            this.logger.error({ err: error }, 'Failed to fetch retention');
            res.status(500).json({ error: 'InternalError', message: 'Failed to fetch retention' });
        }
    }

    /**
     * GET /api/admin/users/analytics/conversion-funnel?bots=exclude
     * Binary conversion funnel (distinct tids → tids ever logged in), plus
     * the composed acquisition stage (`newAccountVisitors`).
     *
     * The acquisition stage crosses two stores on purpose: ClickHouse knows
     * which accounts appeared logged-in during the window, but only the
     * identity module knows when an account was *created* (Better Auth
     * `createdAt`) — the ground truth a first-login-event proxy cannot
     * match (re-logins after TTL expiry of old rows would re-mint
     * long-standing accounts as "new"). Resolved via the `'accounts'`
     * registry service; when identity is unavailable the stage reads 0
     * rather than failing the funnel.
     */
    async getConversionFunnel(req: Request, res: Response): Promise<void> {
        const range = resolveAnalyticsRange(req.query);
        const excludeBots = parseExcludeBots(req.query.bots);
        try {
            // Composition lives in the service so this route and the
            // tronrelic-get-audience-behavior AI tool cannot drift into
            // reporting different funnels for the same window.
            const response = await composeConversionFunnel(
                this.trafficService,
                this.serviceRegistry.get<IAccountDirectoryService>('accounts'),
                range,
                excludeBots
            );
            res.json(response);
        } catch (error) {
            this.logger.error({ err: error }, 'Failed to fetch conversion funnel');
            res.status(500).json({ error: 'InternalError', message: 'Failed to fetch conversion funnel' });
        }
    }

    /**
     * GET /api/admin/users/analytics/campaign-performance?limit=&bots=exclude
     * UTM-campaign aggregates joined to the binary conversion.
     */
    async getCampaignPerformance(req: Request, res: Response): Promise<void> {
        const range = resolveAnalyticsRange(req.query);
        const limit = parsePositiveInt(req.query.limit, 20, MAX_LIMIT);
        const excludeBots = parseExcludeBots(req.query.bots);
        try {
            res.json({ data: await this.trafficService.getCampaignPerformance(range, limit, excludeBots) });
        } catch (error) {
            this.logger.error({ err: error }, 'Failed to fetch campaign performance');
            res.status(500).json({ error: 'InternalError', message: 'Failed to fetch campaign performance' });
        }
    }

    /**
     * GET /api/admin/users/analytics/engagement?bots=exclude
     * Average duration, pages/session, bounce rate (session events).
     */
    async getEngagementMetrics(req: Request, res: Response): Promise<void> {
        const range = resolveAnalyticsRange(req.query);
        const excludeBots = parseExcludeBots(req.query.bots);
        try {
            res.json(await this.trafficService.getEngagementMetrics(range, excludeBots));
        } catch (error) {
            this.logger.error({ err: error }, 'Failed to fetch engagement metrics');
            res.status(500).json({ error: 'InternalError', message: 'Failed to fetch engagement metrics' });
        }
    }

    /**
     * GET /api/admin/users/analytics/overview
     * BA-derived account count and wallet-adoption rate. Resolves the identity
     * services from the registry at request time.
     */
    async getOverview(_req: Request, res: Response): Promise<void> {
        try {
            const accounts = this.serviceRegistry.get<IAccountDirectoryService>('accounts');
            const wallets = this.serviceRegistry.get<IWalletService>('wallets');
            const totalAccounts = accounts ? await accounts.countAccounts() : 0;
            const accountsWithWallets = wallets ? await wallets.countDistinctOwners() : 0;
            res.json({
                totalAccounts,
                accountsWithWallets,
                walletAdoptionRate: totalAccounts > 0 ? accountsWithWallets / totalAccounts : 0,
                clickhouseEnabled: this.trafficService.isEnabled()
            });
        } catch (error) {
            this.logger.error({ err: error }, 'Failed to fetch account overview');
            res.status(500).json({ error: 'InternalError', message: 'Failed to fetch overview' });
        }
    }

    // ────────────────────────────────────────────────────────────────────────
    // Ignore list (/api/admin/users/analytics/ignored-users, /account-search)
    // ────────────────────────────────────────────────────────────────────────

    /**
     * GET /api/admin/users/analytics/ignored-users
     * The registered accounts currently excluded from every stat.
     */
    async getIgnoredUsers(_req: Request, res: Response): Promise<void> {
        try {
            res.json({ users: await this.ignoredUsersService.list() });
        } catch (error) {
            this.logger.error({ err: error }, 'Failed to list ignored users');
            res.status(500).json({ error: 'InternalError', message: 'Failed to list ignored users' });
        }
    }

    /**
     * POST /api/admin/users/analytics/ignored-users  Body: { userId }.
     * Add an account to the always-on ignore list. Resolves the account's
     * email/name from the identity directory for display, adds it, then
     * refreshes TrafficService's cache so the exclusion takes effect at once.
     * The account need not exist in the directory (it may have been deleted),
     * so an unresolved id is still accepted — the id, not the email, is what
     * filters the stats.
     */
    async addIgnoredUser(req: Request, res: Response): Promise<void> {
        const userId = typeof req.body?.userId === 'string' ? req.body.userId.trim() : '';
        if (!userId) {
            res.status(400).json({ error: 'ValidationError', message: 'userId is required' });
            return;
        }
        try {
            const accounts = this.serviceRegistry.get<IAccountDirectoryService>('accounts');
            const account = accounts && BA_USER_ID_PATTERN.test(userId)
                ? await accounts.getAccount(userId)
                : null;
            await this.ignoredUsersService.add({
                userId,
                email: account?.email ?? null,
                name: account?.name ?? null
            });
            await this.refreshIgnoredUsersCache();
            res.json({ users: await this.ignoredUsersService.list() });
        } catch (error) {
            this.logger.error({ err: error }, 'Failed to add ignored user');
            res.status(500).json({ error: 'InternalError', message: 'Failed to add ignored user' });
        }
    }

    /**
     * DELETE /api/admin/users/analytics/ignored-users/:userId
     * Remove an account from the ignore list; its full history returns to every
     * stat immediately (the rows were only ever filtered, never deleted).
     */
    async removeIgnoredUser(req: Request, res: Response): Promise<void> {
        const userId = typeof req.params.userId === 'string' ? req.params.userId.trim() : '';
        if (!userId) {
            res.status(400).json({ error: 'ValidationError', message: 'userId is required' });
            return;
        }
        try {
            await this.ignoredUsersService.remove(userId);
            await this.refreshIgnoredUsersCache();
            res.json({ users: await this.ignoredUsersService.list() });
        } catch (error) {
            this.logger.error({ err: error }, 'Failed to remove ignored user');
            res.status(500).json({ error: 'InternalError', message: 'Failed to remove ignored user' });
        }
    }

    /**
     * GET /api/admin/users/analytics/account-search?q=
     * Resolve accounts for the ignore-list add box. A query that looks like a
     * Better Auth user id resolves that account directly; anything else is a
     * case-insensitive email/name search through the identity directory. Returns
     * an empty list (not an error) when the accounts service is unavailable, so
     * the add box degrades to paste-a-user-id rather than breaking.
     */
    async searchAccounts(req: Request, res: Response): Promise<void> {
        const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
        if (!q) {
            res.json({ accounts: [] });
            return;
        }
        try {
            const directory = this.serviceRegistry.get<IAccountDirectoryService>('accounts');
            if (!directory) {
                res.json({ accounts: [] });
                return;
            }
            if (BA_USER_ID_PATTERN.test(q)) {
                const account = await directory.getAccount(q);
                res.json({ accounts: account ? [{ id: account.id, email: account.email, name: account.name }] : [] });
                return;
            }
            const { accounts } = await directory.listAccounts({ search: q, limit: ACCOUNT_SEARCH_LIMIT });
            res.json({ accounts: accounts.map(a => ({ id: a.id, email: a.email, name: a.name })) });
        } catch (error) {
            this.logger.error({ err: error }, 'Failed to search accounts');
            res.status(500).json({ error: 'InternalError', message: 'Failed to search accounts' });
        }
    }

    // ────────────────────────────────────────────────────────────────────────
    // Google Search Console (/api/admin/users/analytics/gsc/*)
    // ────────────────────────────────────────────────────────────────────────

    /**
     * GET /api/admin/users/analytics/gsc/status
     * GSC configuration status.
     */
    async getGscStatus(_req: Request, res: Response): Promise<void> {
        try {
            res.json(await this.gscService.getStatus());
        } catch (error) {
            this.logger.error({ err: error }, 'Failed to fetch GSC status');
            res.status(500).json({ error: 'InternalError', message: 'Failed to fetch GSC status' });
        }
    }

    /**
     * POST /api/admin/users/analytics/gsc/credentials
     * Save GSC service-account credentials. Body: { serviceAccountJson, siteUrl }.
     */
    async saveGscCredentials(req: Request, res: Response): Promise<void> {
        const { serviceAccountJson, siteUrl } = req.body ?? {};
        if (typeof serviceAccountJson !== 'string' || typeof siteUrl !== 'string') {
            res.status(400).json({ error: 'ValidationError', message: 'serviceAccountJson and siteUrl are required' });
            return;
        }
        try {
            await this.gscService.saveCredentials(serviceAccountJson, siteUrl);
            // Return the fresh status, not a bare { success } — the client types
            // this call as IGscStatus and stores the result directly in panel
            // state. A success-only body would null out configured/siteUrl/
            // lastFetch until a separate refresh.
            res.json(await this.gscService.getStatus());
        } catch (error) {
            this.logger.error({ err: error }, 'Failed to save GSC credentials');
            res.status(500).json({ error: 'InternalError', message: 'Failed to save GSC credentials' });
        }
    }

    /**
     * DELETE /api/admin/users/analytics/gsc/credentials
     * Remove stored GSC credentials.
     */
    async removeGscCredentials(_req: Request, res: Response): Promise<void> {
        try {
            await this.gscService.removeCredentials();
            res.json({ success: true });
        } catch (error) {
            this.logger.error({ err: error }, 'Failed to remove GSC credentials');
            res.status(500).json({ error: 'InternalError', message: 'Failed to remove GSC credentials' });
        }
    }

    /**
     * POST /api/admin/users/analytics/gsc/refresh
     * Trigger an on-demand GSC fetch.
     */
    async refreshGscData(_req: Request, res: Response): Promise<void> {
        try {
            res.json(await this.gscService.fetchAndStore());
        } catch (error) {
            this.logger.error({ err: error }, 'Failed to refresh GSC data');
            res.status(500).json({ error: 'InternalError', message: 'Failed to refresh GSC data' });
        }
    }

    /**
     * GET /api/admin/users/analytics/gsc/keywords?periodHours=168&limit=25
     * Aggregated GSC keywords (clicks/impressions/CTR/position) for the
     * window, read from the permanent archive. The window is `periodHours`,
     * `period=all`, or `startDate`+`endDate`; see {@link parseGscWindow}.
     * Returns an empty array until data has been archived. The response
     * carries `windowStart`/`windowEnd` — the dates actually covered — so the
     * UI can label the period truthfully.
     */
    async getGscKeywords(req: Request, res: Response): Promise<void> {
        const parsed = parseGscWindow(req.query);
        const limit = parsePositiveInt(req.query.limit, 25, MAX_LIMIT);
        if ('error' in parsed) {
            res.status(400).json({ error: 'ValidationError', message: parsed.error });
        } else {
            try {
                const result = await this.gscService.getKeywords(parsed.window, { limit });
                res.json({ window: parsed.window, limit, ...result });
            } catch (error) {
                this.logger.error({ err: error }, 'Failed to fetch GSC keywords');
                res.status(500).json({ error: 'InternalError', message: 'Failed to fetch GSC keywords' });
            }
        }
    }

    /**
     * GET /api/admin/users/analytics/gsc/pages?periodHours=168&limit=25
     * Aggregated GSC landing pages (clicks/impressions/CTR/position) for the
     * window. Backed by the [page, date] totals, which are immune to query
     * anonymization — so this surfaces where clicks actually landed even when
     * no keyword can be attributed to them. Same window parameters as
     * `/gsc/keywords`; carries `windowStart`/`windowEnd` for a truthful label.
     */
    async getGscPages(req: Request, res: Response): Promise<void> {
        const parsed = parseGscWindow(req.query);
        const limit = parsePositiveInt(req.query.limit, 25, MAX_LIMIT);
        if ('error' in parsed) {
            res.status(400).json({ error: 'ValidationError', message: parsed.error });
        } else {
            try {
                const result = await this.gscService.getPages(parsed.window, { limit });
                res.json({ window: parsed.window, limit, ...result });
            } catch (error) {
                this.logger.error({ err: error }, 'Failed to fetch GSC pages');
                res.status(500).json({ error: 'InternalError', message: 'Failed to fetch GSC pages' });
            }
        }
    }

    /**
     * GET /api/admin/users/analytics/gsc/keyword-pages?periodHours=168
     * Aggregated GSC keyword→page pairs for the window — which pages each
     * keyword surfaced. Uncapped by default (returns every pair); an optional
     * `limit` requests fewer. Read from the keyword rows (the only rows
     * carrying query and page together), so it inherits GSC's low-volume-query
     * anonymization exactly as the keyword panel does; its clicks will not
     * fully reconcile with the anonymization-immune page totals. Same window
     * parameters as `/gsc/keywords`.
     */
    async getGscKeywordPages(req: Request, res: Response): Promise<void> {
        const parsed = parseGscWindow(req.query);
        // Uncapped by design — the pairs view must be exhaustive to fully
        // account for every keyword→page combination. An explicit ?limit=
        // still lets a caller request fewer, but there is no default ceiling.
        const limit = req.query.limit === undefined
            ? undefined
            : parsePositiveInt(req.query.limit, 1, Number.MAX_SAFE_INTEGER);
        if ('error' in parsed) {
            res.status(400).json({ error: 'ValidationError', message: parsed.error });
        } else {
            try {
                const result = await this.gscService.getKeywordPagePairs(parsed.window, { limit });
                res.json({ window: parsed.window, limit, ...result });
            } catch (error) {
                this.logger.error({ err: error }, 'Failed to fetch GSC keyword-page pairs');
                res.status(500).json({ error: 'InternalError', message: 'Failed to fetch GSC keyword-page pairs' });
            }
        }
    }

    /**
     * GET /api/admin/users/analytics/gsc/keywords-by-day?periodHours=720&topN=15&granularity=day
     * The click and impression trend, each bucket listing its top keywords.
     * Same window parameters as `/gsc/keywords`. `granularity` (`day`,
     * `week`, or `month`) is optional; omitted, the service picks one that
     * keeps the series near a hundred points. The path keeps its name for
     * existing callers even though a bucket can be a week or a month.
     */
    async getGscKeywordsByDay(req: Request, res: Response): Promise<void> {
        const parsed = parseGscWindow(req.query);
        const topN = parsePositiveInt(req.query.topN, 15, MAX_LIMIT);
        const granularity = req.query.granularity;
        if ('error' in parsed) {
            res.status(400).json({ error: 'ValidationError', message: parsed.error });
        } else if (granularity !== undefined && !GSC_GRANULARITIES.includes(granularity as GscGranularity)) {
            res.status(400).json({ error: 'ValidationError', message: `granularity must be one of: ${GSC_GRANULARITIES.join(', ')}` });
        } else {
            try {
                res.json(await this.gscService.getKeywordTrend(parsed.window, topN, granularity as GscGranularity | undefined));
            } catch (error) {
                this.logger.error({ err: error }, 'Failed to fetch GSC keyword trend');
                res.status(500).json({ error: 'InternalError', message: 'Failed to fetch GSC keyword trend' });
            }
        }
    }

    /**
     * GET /api/admin/users/analytics/ai-tools
     *
     * List this module's AI tools with their capability classification and live
     * enabled state, so the AI tab can show an operator exactly what a model may
     * ask of the analytics surface. A proxy onto the core registry rather than a
     * second source of truth — the enabled state it reports is the same one
     * `/system/ai-tools` governs.
     *
     * 503s when the registry is absent (the ai-tools module unavailable), because
     * an empty list would read as "traffic registers no AI tools" when in fact
     * nothing could be asked.
     */
    async getAiTools(_req: Request, res: Response): Promise<void> {
        try {
            const registry = this.serviceRegistry.get<IAiToolRegistry>('ai-tools');
            if (!registry) {
                res.status(503).json({ error: 'ServiceUnavailable', message: 'AI tool registry unavailable' });
                return;
            }
            res.json({ tools: listOwnAiTools(registry) });
        } catch (error) {
            this.logger.error({ err: error }, 'Failed to list traffic AI tools');
            res.status(500).json({ error: 'InternalError', message: 'Failed to list traffic AI tools' });
        }
    }

    /**
     * PATCH /api/admin/users/analytics/ai-tools/:name  body: { enabled: boolean }
     *
     * Enable or disable one traffic AI tool. The ownership check is not
     * cosmetic: without it this route would be a general-purpose switch for any
     * provider's tools that happens to sit behind the traffic admin surface, so
     * a name belonging to another provider 404s exactly like an unknown one.
     */
    async setAiToolEnabled(req: Request, res: Response): Promise<void> {
        const name = String(req.params.name ?? '');
        const enabled = (req.body as { enabled?: unknown } | undefined)?.enabled;

        // Strict boolean only — a coerced truthy string could flip a tool the
        // opposite of the operator's intent.
        if (typeof enabled !== 'boolean') {
            res.status(400).json({ error: 'BadRequest', message: 'enabled must be a boolean' });
            return;
        }

        try {
            const registry = this.serviceRegistry.get<IAiToolRegistry>('ai-tools');
            if (!registry) {
                res.status(503).json({ error: 'ServiceUnavailable', message: 'AI tool registry unavailable' });
                return;
            }

            const owned = listOwnAiTools(registry).some(tool => tool.name === name);
            if (!owned) {
                res.status(404).json({ error: 'NotFound', message: 'Unknown traffic AI tool' });
                return;
            }

            await registry.setEnabled(name, enabled);
            const tool = listOwnAiTools(registry).find(entry => entry.name === name);
            res.json({ tool });
        } catch (error) {
            this.logger.error({ err: error, name }, 'Failed to update traffic AI tool');
            res.status(500).json({ error: 'InternalError', message: 'Failed to update traffic AI tool' });
        }
    }
}
