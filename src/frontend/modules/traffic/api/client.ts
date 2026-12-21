/**
 * Traffic module analytics + Google Search Console API client.
 *
 * Typed admin API calls backing the `/system/traffic` analytics dashboards.
 * Visitor counts, traffic-source breakdowns, geo/device distributions,
 * engagement, the binary conversion funnel, the Better Auth account
 * overview, and GSC configuration — all served from the ClickHouse-backed
 * `traffic_events` store via the traffic module's admin routes.
 *
 * Authorization rides the same-origin Better Auth session cookie; the
 * backend `requireAdmin` middleware resolves it per request, so no call
 * here carries an explicit admin token.
 */

import type { IBotRule, IBotRuleConditions, IBotRuleInput, IBotRulePreview, IBotRuleStats, IBotRuleSuggestion, IPageFlow, PageFlowScope } from '@/types';
import { apiClient } from '../../../lib/api';

// ============================================================================
// Visitor Analytics Types
// ============================================================================

/**
 * Daily visitor count data point.
 */
export interface IDailyVisitorData {
    date: string;
    count: number;
}

/** Valid period options for visitor origin queries. */
export type VisitorPeriod = '24h' | '7d' | '30d' | '90d';

/**
 * UTM campaign parameters for traffic origin display.
 */
export interface IUtmParams {
    source?: string;
    medium?: string;
    campaign?: string;
    term?: string;
    content?: string;
}

/**
 * Visitor origin summary for admin analytics.
 *
 * Represents traffic acquisition data from a visitor's first-ever session,
 * combined with lifetime engagement metrics.
 */
export interface IVisitorOrigin {
    userId: string;
    firstSeen: string;
    lastSeen: string;
    country: string | null;
    referrerDomain: string | null;
    landingPage: string | null;
    device: string;
    utm: IUtmParams | null;
    searchKeyword: string | null;
    sessionsCount: number;
    pageViews: number;
    /**
     * First-touch salted subnet hash — an opaque source-correlation key.
     * Identical values mean the same /24 (IPv4) or /48 (IPv6) network;
     * `null` for rows written before the column existed.
     */
    subnetHash: string | null;
}

// ============================================================================
// Visitor Analytics API Functions
// ============================================================================

/**
 * Get daily unique visitor counts for charting (admin endpoint).
 * @param days - Number of days to look back (default: 90)
 * @param options - `excludeBots` restricts counts to human-classified rows
 * @returns Array of daily visitor count data points
 */
export async function adminGetDailyVisitors(days: number = 90,
    options?: { excludeBots?: boolean }
): Promise<IDailyVisitorData[]> {
    // The ClickHouse-backed endpoint takes a date window, not a `days` count;
    // convert. Backend returns { data: [{ day, visitors }] }.
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    const response = await apiClient.get('/admin/users/analytics/daily-visitors', {
        params: {
            startDate: since.toISOString(),
            endDate: new Date().toISOString(),
            ...(options?.excludeBots ? { bots: 'exclude' } : {})
        }
    });
    const rows = (response.data as { data?: Array<{ day: string; visitors: number }> }).data ?? [];
    return rows.map(r => ({ date: r.day, count: r.visitors }));
}

/**
 * Get anonymous first touches first seen within the specified period (admin
 * endpoint).
 *
 * A first touch is the earliest `bootstrap` row for a cookieless visitor —
 * server-recorded by the Next.js middleware, so this surface includes bots,
 * crawlers, and unfurlers unless `excludeBots` restricts it to
 * human-classified rows. Filtered by global first-seen (new arrivals in the
 * window) and sorted most recent first.
 * @param options - Period, pagination, and bot-filter options
 * @returns Paginated list of first-touch origins
 */
export async function adminGetAnonymousFirstTouches(options?: { period?: VisitorPeriod; customRange?: { startDate: string; endDate: string }; limit?: number; skip?: number; excludeBots?: boolean }
): Promise<{ visitors: IVisitorOrigin[]; total: number }> {
    const { excludeBots, customRange, period, ...rest } = options ?? {};
    const response = await apiClient.get('/admin/users/analytics/new-users', {
        params: {
            ...rest,
            ...(customRange ? customRange : { period }),
            ...(excludeBots ? { bots: 'exclude' } : {})
        }
    });
    return response.data as { visitors: IVisitorOrigin[]; total: number };
}

/**
 * One high-volume source network flagged as possible automated traffic. The
 * `subnetHash` matches {@link IVisitorOrigin.subnetHash}, so the New Visitors
 * table can badge rows from a flagged network. An annotation only — these are
 * never excluded from visitor counts, because busy shared egress points
 * (offices, VPNs, carriers) also concentrate real visitors.
 */
export interface IFlaggedSubnet {
    /** Salted /24 (IPv4) or /48 (IPv6) hash — matches IVisitorOrigin.subnetHash. */
    subnetHash: string;
    /** Total events from the network in the window. */
    requests: number;
    /** Distinct tids from the network. */
    visitors: number;
    /** Distinct tids that ran JS (emitted a page event) — the human-leaning subset. */
    pageVisitors: number;
}

/**
 * Get source networks flagged as high-volume for the window (admin endpoint).
 *
 * Annotation surface for the Visitors tab — networks whose request volume
 * suggests automation. Never filters visitor counts; the operator judges.
 * @param options - Period / custom range and row limit
 * @returns Flagged networks, highest request volume first
 */
export async function adminGetFlaggedSubnets(options?: { period?: AnalyticsPeriod; customRange?: ICustomDateRange; limit?: number }
): Promise<IFlaggedSubnet[]> {
    const { customRange, period, ...rest } = options ?? {};
    const response = await apiClient.get('/admin/users/analytics/flagged-subnets', {
        params: { ...rest, ...(customRange ? customRange : { period }) }
    });
    return (response.data as { data?: IFlaggedSubnet[] }).data ?? [];
}

/** Which subject a page-hit clickstream drill-down keys on. */
export type PageHitSubject = 'tid' | 'user';

/**
 * One row of the unified Visitors table — a single tid carrying both its
 * first-touch acquisition and its in-window behaviour.
 *
 * Rows are keyed on the tid, never the account: that is the unit a Visitor is
 * defined in, and the only key an anonymous row has. One account browsing from
 * several browsers therefore appears as several rows sharing an `accountId`.
 * `isNew` (window-scoped first-seen) and `accountId` are independent — a
 * visitor can be new and registered at once.
 */
export interface IVisitorRow {
    /** The analytics tid (UUID) — row key and drill-down key. */
    id: string;
    /** Better Auth account id if the tid carried one in the window, else null. */
    accountId: string | null;
    /** Whether the tid's global first-seen falls inside the window. */
    isNew: boolean;
    /** Global first-seen — not clamped to the window. */
    firstSeen: string;
    lastSeen: string;
    pageViews: number;
    distinctPaths: number;
    lastPath: string | null;
    /** First-touch acquisition channel, or null when unclassified. */
    channel: string | null;
    referrerDomain: string | null;
    landingPage: string | null;
    utm: IVisitorOrigin['utm'];
    country: string | null;
    device: string;
    /** Latest in-window bot classification; null means unclassified. */
    botClass: string | null;
    /** First-touch subnet hash — matches {@link IFlaggedSubnet.subnetHash}. */
    subnetHash: string | null;
    /**
     * First-touch salted per-client IP hash, read from the same earliest row as
     * `subnetHash`. Narrower than the subnet: it separates two clients that
     * share one office, VPN, or carrier network. Raw IPs are never stored.
     */
    ipHash: string | null;
    /** Latest in-window User-Agent — same row `device` and `botClass` derive from. */
    userAgent: string | null;
}

/** One page hit in a subject's clickstream drill-down. */
export interface IPageHit {
    timestamp: string;
    path: string;
    referer: string | null;
    device: string;
    country: string | null;
}

/**
 * Get the unified Visitors table for the window (admin endpoint).
 *
 * One row per visitor (tid that ran JavaScript in the window), carrying
 * acquisition and behaviour together. Replaces the three reads the tab used
 * before — new arrivals, anonymous activity, registered activity — which could
 * not express that a visitor was both returning and registered, and applied the
 * bot filter to only the first of the three.
 * @param options - Period / custom range, pagination, and bot-filter options
 * @returns Paginated visitor rows plus the unpaginated visitor total
 */
export async function adminGetVisitors(options?: {
    period?: VisitorPeriod; customRange?: { startDate: string; endDate: string };
    limit?: number; skip?: number; excludeBots?: boolean; accountId?: string;
}): Promise<{ rows: IVisitorRow[]; total: number }> {
    const { customRange, period, excludeBots, accountId, ...rest } = options ?? {};
    const response = await apiClient.get('/admin/users/analytics/visitors', {
        params: {
            ...rest,
            ...(customRange ? customRange : { period }),
            ...(excludeBots ? { bots: 'exclude' } : {}),
            ...(accountId ? { accountId } : {})
        }
    });
    return response.data as { rows: IVisitorRow[]; total: number };
}

/**
 * Get the ordered page-hit clickstream for one subject (admin endpoint) —
 * every page the tid or account hit in the window, newest first.
 * @param subject - `'tid'` (anonymous) or `'user'` (registered)
 * @param id - The subject key (a UUID for `'tid'`, the user id for `'user'`)
 * @param options - Period, limit options
 * @returns The subject's page hits
 */
export async function adminGetPageHits(subject: PageHitSubject,
    id: string,
    options?: { period?: VisitorPeriod; customRange?: { startDate: string; endDate: string }; limit?: number }
): Promise<IPageHit[]> {
    const { customRange, period, ...rest } = options ?? {};
    const response = await apiClient.get('/admin/users/analytics/page-hits', {
        params: { subject, id, ...rest, ...(customRange ? customRange : { period }) }
    });
    return (response.data as { data?: IPageHit[] }).data ?? [];
}

// ============================================================================
// Aggregate Analytics Types
// ============================================================================

/** Valid period options for aggregate analytics queries. */
export type AnalyticsPeriod = '24h' | '7d' | '30d' | '90d' | 'custom';

/** Custom date range parameters sent as ISO date strings. */
export interface ICustomDateRange {
    /** Start date ISO string (e.g. '2026-03-01T00:00:00.000Z'). */
    startDate: string;
    /** End date ISO string (e.g. '2026-03-15T23:59:59.999Z'). */
    endDate: string;
}

/** Traffic source entry in aggregate breakdown. Visitors is the primary measure. */
export interface ITrafficSource {
    source: string;
    category: string;
    /** Distinct visitors (tids) — the primary measure. */
    visitors: number;
    /** Raw event rows. */
    count: number;
    /** Share of total visitors (0-100, one decimal). */
    percentage: number;
}

/** GSC keyword data with full metrics from Google Search Console. */
export interface IGscKeyword {
    /** Search keyword */
    keyword: string;
    /** Total clicks */
    clicks: number;
    /** Total impressions */
    impressions: number;
    /** Average click-through rate (0-1) */
    ctr: number;
    /** Average position in search results */
    position: number;
}

/** Detailed breakdown for a single traffic source (drill-down). */
export interface ITrafficSourceDetails {
    source: string;
    visitors: number;
    landingPages: Array<{ path: string; count: number; percentage: number }>;
    countries: Array<{ country: string; count: number; percentage: number }>;
    devices: Array<{ device: string; count: number; percentage: number }>;
    utmCampaigns: Array<{ source: string; medium: string; campaign: string; count: number }>;
    searchKeywords: Array<{ keyword: string; count: number }>;
    gscKeywords?: IGscKeyword[];
    engagement: { avgSessions: number; avgPageViews: number; avgDuration: number };
    conversion: { walletsConnected: number; walletsVerified: number; conversionRate: number };
}

/** Landing page entry — first-touch entry paths with distinct visitors. */
export interface ILandingPage {
    path: string;
    visitors: number;
}

/** Country entry in geographic distribution. Visitors is the primary measure. */
export interface IGeoEntry {
    country: string;
    /** Distinct visitors (tids) — the primary measure. */
    count: number;
    /** Share of total visitors (0-100, one decimal). */
    percentage: number;
}

/** Device category entry. Visitors is the primary measure. */
export interface IDeviceEntry {
    device: string;
    /** Distinct visitors (tids) — the primary measure. */
    count: number;
    /** Share of total visitors (0-100, one decimal). */
    percentage: number;
}

/** Screen size category entry. */
export interface IScreenSizeEntry {
    screenSize: string;
    count: number;
    percentage: number;
}

/**
 * UTM campaign performance entry. First-touch attributed: `visitors` are the
 * tids whose bootstrap row carried the campaign. `conversions` counts those
 * visitors who were logged in at any point during the window (login
 * attribution, not new signups) — the UI labels it accordingly.
 */
export interface ICampaignEntry {
    source: string;
    medium: string;
    campaign: string;
    visitors: number;
    /** Distinct logged-in visitors attributed to the campaign. */
    conversions: number;
    /** conversions / visitors, whole percent. */
    conversionRate: number;
}

/** Engagement metrics summary. */
export interface IEngagementMetrics {
    avgSessionDuration: number;
    avgPagesPerSession: number;
    bounceRate: number;
    avgSessionsPerUser: number;
    totalUsers: number;
}

/** Conversion funnel stage. */
export interface IFunnelStage {
    stage: string;
    count: number;
    percentage: number;
    dropOff: number;
}

/** Daily new vs returning visitor entry. */
export interface IRetentionEntry {
    date: string;
    newVisitors: number;
    returningVisitors: number;
}

/**
 * Categorize a referrer domain into a coarse traffic-source bucket for the
 * dashboard badge. The ClickHouse `traffic_events` store only carries the raw
 * referrer domain (or `'direct'`), so the category is derived client-side.
 *
 * @param source - Referrer domain or `'direct'`.
 * @returns One of `'direct' | 'organic' | 'social' | 'referral'`.
 */
function categorizeTrafficSource(source: string): string {
    if (!source || source === 'direct') return 'direct';
    const s = source.toLowerCase();
    if (/(google|bing|duckduckgo|yahoo|baidu|yandex|ecosia)\./.test(s)) return 'organic';
    if (/(twitter|x\.com|t\.co|facebook|fb\.com|reddit|linkedin|instagram|youtube|tiktok|telegram|t\.me)/.test(s)) return 'social';
    return 'referral';
}

// ============================================================================
// Aggregate Analytics API Functions
// ============================================================================

/**
 * Get aggregate traffic source breakdown (admin endpoint).
 * @param period - Lookback period (default: '30d')
 * @param customRange - Custom date range overriding the period
 * @param excludeBots - Restrict to human-classified rows
 * @returns Traffic sources with visitor counts and percentages
 */
export async function adminGetTrafficSources(period: AnalyticsPeriod = '30d',
    customRange?: ICustomDateRange,
    excludeBots?: boolean
): Promise<{ sources: ITrafficSource[]; total: number }> {
    const params = {
        ...(customRange ? customRange : { period }),
        ...(excludeBots ? { bots: 'exclude' } : {})
    };
    const response = await apiClient.get('/admin/users/analytics/traffic-sources', {
        params
    });
    // Backend returns { data: [{ source, visitors, count, channel }] }.
    // `channel` is the server's canonical write-time classification
    // (UTM-medium-aware: direct/organic/paid/social/email/ai/referral);
    // the local regex remains only as a fallback for older backends.
    const rows = (response.data as {
        data?: Array<{ source: string; visitors: number; count: number; channel?: string }>
    }).data ?? [];
    const total = rows.reduce((sum, r) => sum + (r.visitors ?? 0), 0);
    const sources: ITrafficSource[] = rows.map(r => ({
        source: r.source,
        category: r.channel ?? categorizeTrafficSource(r.source),
        visitors: r.visitors,
        count: r.count,
        percentage: total > 0 ? Math.round((r.visitors / total) * 1000) / 10 : 0
    }));
    return { sources, total };
}

/**
 * Get detailed breakdown for a specific traffic source (admin endpoint).
 *
 * Returns landing pages, countries, devices, UTM campaigns, search keywords,
 * engagement metrics, and conversion rates for visitors from the given source.
 * @param source - Referrer domain (e.g. 'duckduckgo.com') or 'direct'
 * @param period - Lookback period (default: '30d')
 * @param customRange - Custom date range overriding the period
 * @param excludeBots - Restrict to human-classified rows
 * @returns Detailed source breakdown
 */
export async function adminGetTrafficSourceDetails(source: string,
    period: AnalyticsPeriod = '30d',
    customRange?: ICustomDateRange,
    excludeBots?: boolean
): Promise<ITrafficSourceDetails> {
    const params = {
        source,
        ...(customRange ? customRange : { period }),
        ...(excludeBots ? { bots: 'exclude' } : {})
    };
    const response = await apiClient.get('/admin/users/analytics/traffic-source-details', {
        params
    });
    return response.data as ITrafficSourceDetails;
}

/**
 * Get top landing pages by visitor count (admin endpoint).
 * @param options - Period, limit, and bot-filter options
 * @returns Landing pages with engagement metrics
 */
export async function adminGetTopLandingPages(options?: { period?: AnalyticsPeriod; limit?: number; customRange?: ICustomDateRange; excludeBots?: boolean }
): Promise<{ pages: ILandingPage[]; totalPages: number; totalVisitors: number }> {
    const { customRange, excludeBots, ...rest } = options ?? {};
    const params = {
        ...(customRange ? { ...customRange, limit: rest.limit } : rest),
        ...(excludeBots ? { bots: 'exclude' } : {})
    };
    const response = await apiClient.get('/admin/users/analytics/top-landing-pages', {
        params
    });
    // Backend returns { data: [{ path, visitors, count }] } restricted to
    // first-touch bootstrap rows, so these are true entry pages.
    const rows = (response.data as { data?: Array<{ path: string; visitors: number; count: number }> }).data ?? [];
    const pages: ILandingPage[] = rows.map(r => ({ path: r.path, visitors: r.visitors }));
    return { pages, totalPages: pages.length, totalVisitors: rows.reduce((sum, r) => sum + (r.visitors ?? 0), 0) };
}

/**
 * Get geographic distribution of visitors (admin endpoint).
 * @param options - Period, limit, and bot-filter options
 * @returns Country distribution with visitor counts
 */
export async function adminGetGeoDistribution(options?: { period?: AnalyticsPeriod; limit?: number; customRange?: ICustomDateRange; excludeBots?: boolean }
): Promise<{ countries: IGeoEntry[]; total: number }> {
    const { customRange, excludeBots, ...rest } = options ?? {};
    const params = {
        ...(customRange ? { ...customRange, limit: rest.limit } : rest),
        ...(excludeBots ? { bots: 'exclude' } : {})
    };
    const response = await apiClient.get('/admin/users/analytics/geo-distribution', {
        params
    });
    // Backend returns { data: [{ country, visitors, count }] }; visitors is
    // the primary measure; derive percentage from it.
    const rows = (response.data as { data?: Array<{ country: string | null; visitors: number; count: number }> }).data ?? [];
    const total = rows.reduce((sum, r) => sum + (r.visitors ?? 0), 0);
    const countries: IGeoEntry[] = rows.map(r => ({
        country: r.country ?? 'Unknown',
        count: r.visitors,
        percentage: total > 0 ? Math.round((r.visitors / total) * 1000) / 10 : 0
    }));
    return { countries, total };
}

/**
 * Get device and screen size breakdown (admin endpoint).
 * @param period - Lookback period (default: '30d')
 * @param customRange - Custom date range overriding the period
 * @param excludeBots - Restrict to human-classified rows
 * @returns Device and screen size distributions
 */
export async function adminGetDeviceBreakdown(period: AnalyticsPeriod = '30d',
    customRange?: ICustomDateRange,
    excludeBots?: boolean
): Promise<{ devices: IDeviceEntry[]; screenSizes: IScreenSizeEntry[]; total: number }> {
    const params = {
        ...(customRange ? customRange : { period }),
        ...(excludeBots ? { bots: 'exclude' } : {})
    };
    const response = await apiClient.get('/admin/users/analytics/device-breakdown', {
        params
    });
    // Backend returns { data: [{ device, visitors, count }] }; visitors is the
    // primary measure. Screen-size dimension was dropped in the re-platform.
    const rows = (response.data as { data?: Array<{ device: string; visitors: number; count: number }> }).data ?? [];
    const total = rows.reduce((sum, r) => sum + (r.visitors ?? 0), 0);
    const devices: IDeviceEntry[] = rows.map(r => ({
        device: r.device,
        count: r.visitors,
        percentage: total > 0 ? Math.round((r.visitors / total) * 1000) / 10 : 0
    }));
    return { devices, screenSizes: [], total };
}

/**
 * Get UTM campaign performance (admin endpoint).
 * @param options - Period and limit options
 * @returns Campaign entries with conversion rates
 */
export async function adminGetCampaignPerformance(options?: { period?: AnalyticsPeriod; limit?: number; customRange?: ICustomDateRange; excludeBots?: boolean }
): Promise<{ campaigns: ICampaignEntry[]; total: number }> {
    const { customRange, excludeBots, ...rest } = options ?? {};
    const params = {
        ...(customRange ? { ...customRange, limit: rest.limit } : rest),
        ...(excludeBots ? { bots: 'exclude' } : {})
    };
    const response = await apiClient.get('/admin/users/analytics/campaign-performance', {
        params
    });
    // Backend returns { data: [{ campaign, source, medium, visitors,
    // conversions, conversionRate }] }, first-touch attributed (bootstrap
    // rows define the cohort). `conversions` is logged-in visitors (any
    // account, new or returning) — surfaced under that honest name.
    const rows = (response.data as {
        data?: Array<{ campaign: string; source: string; medium: string; visitors: number; conversions: number; conversionRate: number }>
    }).data ?? [];
    const campaigns: ICampaignEntry[] = rows.map(r => ({
        source: r.source,
        medium: r.medium,
        campaign: r.campaign,
        visitors: r.visitors,
        conversions: r.conversions,
        conversionRate: Math.round((r.conversionRate ?? 0) * 100)
    }));
    return { campaigns, total: campaigns.length };
}

/**
 * Get engagement metrics (admin endpoint).
 * @param period - Lookback period (default: '30d')
 * @returns Engagement summary (avg duration, pages/session, bounce rate)
 */
export async function adminGetEngagement(period: AnalyticsPeriod = '30d',
    customRange?: ICustomDateRange,
    excludeBots?: boolean
): Promise<IEngagementMetrics> {
    const params = {
        ...(customRange ? customRange : { period }),
        ...(excludeBots ? { bots: 'exclude' } : {})
    };
    const response = await apiClient.get('/admin/users/analytics/engagement', {
        params
    });
    // Backend returns { sessions, avgDurationMs, pagesPerSession, bounceRate
    // (0-1) }. Convert to the dashboard's seconds + percentage shape. Reads
    // near zero until Phase D wires session-event emission.
    const d = response.data as { sessions: number; avgDurationMs: number; pagesPerSession: number; bounceRate: number };
    return {
        avgSessionDuration: Math.round((d.avgDurationMs ?? 0) / 1000),
        avgPagesPerSession: Math.round((d.pagesPerSession ?? 0) * 10) / 10,
        bounceRate: Math.round((d.bounceRate ?? 0) * 100),
        avgSessionsPerUser: 0,
        totalUsers: d.sessions ?? 0
    };
}

/**
 * Get conversion funnel (admin endpoint).
 * @param period - Lookback period (default: '30d')
 * @returns Funnel stages with drop-off percentages
 */
export async function adminGetConversionFunnel(period: AnalyticsPeriod = '30d',
    customRange?: ICustomDateRange,
    excludeBots?: boolean
): Promise<{ stages: IFunnelStage[] }> {
    const params = {
        ...(customRange ? customRange : { period }),
        ...(excludeBots ? { bots: 'exclude' } : {})
    };
    const response = await apiClient.get('/admin/users/analytics/conversion-funnel', {
        params
    });
    // Backend returns the binary funnel { distinctVisitors, converted,
    // conversionRate (0-1), newAccountVisitors }. Render as three stages,
    // every count in visitor (tid) units — never account units — so each
    // stage is a strict subset of the one above and drop-offs are never
    // negative. This is why the labels say "Visitors", not "Accounts": one
    // account logged in from two browsers/devices is two logged-in tids but
    // one account, so an account-worded label would mislead (and would not
    // nest under the tid-based Visitors stage). "Logged-In Visitors" includes
    // returning account holders (login attribution); "New-Account Visitors"
    // isolates the acquisition signal — tids attributed to accounts *created*
    // during the window (Better Auth createdAt, composed server-side).
    const d = response.data as { distinctVisitors: number; converted: number; conversionRate: number; newAccountVisitors?: number };
    const visitors = d.distinctVisitors ?? 0;
    const converted = d.converted ?? 0;
    const newAccounts = d.newAccountVisitors ?? 0;
    const convPct = Math.round((d.conversionRate ?? 0) * 100);
    const newAccountsPct = visitors > 0 ? Math.round((newAccounts / visitors) * 100) : 0;
    return {
        stages: [
            { stage: 'Visitors', count: visitors, percentage: 100, dropOff: 0 },
            { stage: 'Logged-In Visitors', count: converted, percentage: convPct, dropOff: 100 - convPct },
            { stage: 'New-Account Visitors', count: newAccounts, percentage: newAccountsPct, dropOff: convPct - newAccountsPct }
        ]
    };
}

/**
 * Get new vs returning visitor retention data (admin endpoint).
 * @param period - Lookback period (default: '30d')
 * @returns Daily new vs returning visitor counts
 */
export async function adminGetRetention(period: AnalyticsPeriod = '30d',
    customRange?: ICustomDateRange,
    excludeBots?: boolean
): Promise<{ data: IRetentionEntry[] }> {
    const params = {
        ...(customRange ? customRange : { period }),
        ...(excludeBots ? { bots: 'exclude' } : {})
    };
    const response = await apiClient.get('/admin/users/analytics/retention', {
        params
    });
    // Backend returns { data: [{ day, newVisitors, returningVisitors }] };
    // the component keys retention rows on `date`.
    const rows = (response.data as { data?: Array<{ day: string; newVisitors: number; returningVisitors: number }> }).data ?? [];
    return { data: rows.map(r => ({ date: r.day, newVisitors: r.newVisitors, returningVisitors: r.returningVisitors })) };
}

/** Headline KPIs for one window of the overview trend. */
export interface IOverviewKpis {
    /**
     * Unique Visitors — tids that loaded a page (ran JavaScript) in the window.
     * Cookieless bots never run JS, so they are excluded by construction, not by
     * classification.
     */
    visitors: number;
    /**
     * Visitors whose page rows are human-classified or unclassified — equals
     * `visitors` when bots are excluded; the people half of the split when bots
     * are included. Non-JS bots are already absent from both sides.
     */
    humanVisitors: number;
    /**
     * Visitors whose page rows are bot-classified — a JavaScript-running bot
     * (headless scraper) the classifier caught. 0 when bots are excluded.
     */
    botVisitors: number;
    /** Interactive `page` events. */
    pageviews: number;
    /** Derived sessions (30-minute inactivity rule over page events). */
    sessions: number;
    /** Average derived-session duration in ms. */
    avgDurationMs: number;
    /** Single-page sessions / sessions (0-1). */
    bounceRate: number;
}

/** One landing path and its interactive hit count within a trend bucket. */
export interface IOverviewTrendPath {
    /** The `page`-event path (URL) hit. */
    path: string;
    /** Interactive `page` events on this path in the bucket. */
    hits: number;
}

/** One country and its distinct-visitor count within a trend bucket. */
export interface IOverviewTrendCountry {
    /** ISO-3166 alpha-2 country of the `page`-viewing visitors. */
    country: string;
    /** Distinct visitors (tids) located in this country in the bucket. */
    visitors: number;
}

/** One acquisition source and its distinct-visitor count within a trend bucket. */
export interface IOverviewTrendSource {
    /** First-touch referrer domain (or `direct`) the bucket's visitors are attributed to. */
    source: string;
    /** Distinct visitors (tids) whose first touch came from this source. */
    visitors: number;
}

/** One time bucket of the overview trend series. */
export interface IOverviewTrendPoint {
    /** Bucket start — ISO-8601 UTC for hours, `YYYY-MM-DD` for days. */
    bucket: string;
    visitors: number;
    pageviews: number;
    /** Top 3 most-hit paths in the bucket (page views desc); [] when zero-traffic. */
    topPaths: IOverviewTrendPath[];
    /** Top 3 countries by distinct visitors in the bucket (desc); [] when zero-traffic. */
    topCountries: IOverviewTrendCountry[];
    /** Top 3 acquisition sources by distinct visitors in the bucket (desc); [] when zero-traffic. */
    topSources: IOverviewTrendSource[];
}

/** Unified dashboard headline: KPIs + previous window + zero-filled series. */
export interface IOverviewTrend {
    granularity: 'hour' | 'day';
    current: IOverviewKpis;
    previous: IOverviewKpis;
    series: IOverviewTrendPoint[];
}

/**
 * Get the unified overview trend (admin endpoint): current/previous-window
 * KPIs for delta rendering plus the zero-filled visitors/pageviews series.
 * @param period - Lookback period (default: '30d')
 * @param customRange - Custom date range overriding the period
 * @param excludeBots - Restrict to human-classified rows
 * @returns Granularity, both KPI windows, and the bucket series
 */
export async function adminGetOverviewTrend(period: AnalyticsPeriod = '30d',
    customRange?: ICustomDateRange,
    excludeBots?: boolean
): Promise<IOverviewTrend> {
    const params = {
        ...(customRange ? customRange : { period }),
        ...(excludeBots ? { bots: 'exclude' } : {})
    };
    const response = await apiClient.get('/admin/users/analytics/overview-trend', {
        params
    });
    return response.data as IOverviewTrend;
}

/**
 * Get the count of visitors active in the last five minutes (admin endpoint).
 * @param excludeBots - Restrict to human-classified rows
 * @returns Live visitor count and the window size
 */
export async function adminGetLiveVisitors(excludeBots?: boolean
): Promise<{ visitors: number; windowMinutes: number }> {
    const response = await apiClient.get('/admin/users/analytics/live', {
        params: excludeBots ? { bots: 'exclude' } : {}
    });
    const d = response.data as { visitors?: number; windowMinutes?: number };
    return { visitors: d.visitors ?? 0, windowMinutes: d.windowMinutes ?? 5 };
}

/** Better Auth account overview for the analytics dashboard. */
export interface IAnalyticsOverview {
    /** Total Better Auth accounts. */
    totalAccounts: number;
    /** Accounts with at least one linked wallet. */
    accountsWithWallets: number;
    /** Wallet-adoption rate as a 0-1 fraction. */
    walletAdoptionRate: number;
}

/**
 * Get the Better Auth account overview (admin endpoint): total accounts and
 * the wallet-adoption rate. Not time-windowed.
 * @returns Account count and wallet-adoption metrics.
 */
export async function adminGetAnalyticsOverview(): Promise<IAnalyticsOverview> {
    const response = await apiClient.get('/admin/users/analytics/overview');
    const d = response.data as Partial<IAnalyticsOverview>;
    return {
        totalAccounts: d.totalAccounts ?? 0,
        accountsWithWallets: d.accountsWithWallets ?? 0,
        walletAdoptionRate: d.walletAdoptionRate ?? 0
    };
}

// ============================================================================
// Google Search Console API Functions
// ============================================================================

/** GSC configuration status. */
export interface IGscStatus {
    /** Whether GSC credentials are configured */
    configured: boolean;
    /** GSC property URL */
    siteUrl?: string;
    /** Timestamp of last successful data fetch */
    lastFetch?: string;
    /**
     * Which days the permanent archive holds, so the panel can say how far
     * back the windows reach. Null when the deployment has no ClickHouse.
     */
    history?: { firstDate: string | null; lastDate: string | null; days: number } | null;
}

/**
 * The window a GSC read covers, as query-string parameters: the latest
 * `periodHours` of delivered data, every archived day with `period: 'all'`,
 * or an exact `startDate`–`endDate` range (YYYY-MM-DD), which wins over the rest.
 */
export interface IGscWindowParams {
    /** Latest span of delivered data, in hours. */
    periodHours?: number;
    /** `all` for every archived day. */
    period?: 'all';
    /** First day of an exact range. */
    startDate?: string;
    /** Last day of an exact range, inclusive. */
    endDate?: string;
}

/**
 * Get GSC configuration status (admin endpoint).
 * @returns GSC configuration status
 */
/** One registered account on the always-on analytics ignore list. */
export interface IIgnoredUser {
    /** Better Auth user id — the exclusion key. */
    userId: string;
    /** Account email at add time, for display; null when unresolved. */
    email: string | null;
    /** Account display name at add time; null when unset/unresolved. */
    name: string | null;
    /** ISO timestamp the account was ignored. */
    addedAt: string;
}

/** An account match returned by the ignore-list add search. */
export interface IAccountMatch {
    /** Better Auth user id. */
    id: string;
    /** Account email. */
    email: string;
    /** Display name, or null. */
    name: string | null;
}

/**
 * List the registered accounts currently excluded from every stat.
 * @returns The ignore list, newest addition first.
 */
export async function adminGetIgnoredUsers(): Promise<IIgnoredUser[]> {
    const response = await apiClient.get('/admin/users/analytics/ignored-users');
    return (response.data as { users?: IIgnoredUser[] }).users ?? [];
}

/**
 * Add an account to the ignore list. The exclusion applies to all stats
 * immediately and retroactively.
 * @param userId - Better Auth user id to ignore.
 * @returns The updated ignore list.
 */
export async function adminAddIgnoredUser(userId: string): Promise<IIgnoredUser[]> {
    const response = await apiClient.post('/admin/users/analytics/ignored-users', { userId });
    return (response.data as { users?: IIgnoredUser[] }).users ?? [];
}

/**
 * Remove an account from the ignore list; its full history returns to every
 * stat at once (rows were only filtered, never deleted).
 * @param userId - Better Auth user id to stop ignoring.
 * @returns The updated ignore list.
 */
export async function adminRemoveIgnoredUser(userId: string): Promise<IIgnoredUser[]> {
    const response = await apiClient.delete(`/admin/users/analytics/ignored-users/${encodeURIComponent(userId)}`);
    return (response.data as { users?: IIgnoredUser[] }).users ?? [];
}

/**
 * Search accounts to add to the ignore list — by email/name substring, or an
 * exact Better Auth user id.
 * @param q - The search term.
 * @returns Up to ten matching accounts.
 */
export async function adminSearchAccounts(q: string): Promise<IAccountMatch[]> {
    const response = await apiClient.get('/admin/users/analytics/account-search', { params: { q } });
    return (response.data as { accounts?: IAccountMatch[] }).accounts ?? [];
}

/**
 * Every bot rule with its recent match counts, as the Settings panel shows them.
 */
export interface IBotRuleList {
    /** All rules, newest first, including proposed and rejected ones. */
    rules: IBotRule[];
    /** Match counts for each rule that matched in the last 7 days. */
    stats: IBotRuleStats[];
}

/**
 * List the bot rules and how often each has matched recently, so the panel can
 * show what every rule is doing in one request.
 * @returns The rules and their match counts.
 */
export async function adminGetBotRules(): Promise<IBotRuleList> {
    const response = await apiClient.get('/admin/traffic/bot-rules');
    const data = response.data as Partial<IBotRuleList>;
    return { rules: data.rules ?? [], stats: data.stats ?? [] };
}

/**
 * Create a bot rule. It applies to traffic recorded from now on.
 * @param input - The rule's editable fields.
 * @returns The stored rule.
 */
export async function adminCreateBotRule(input: IBotRuleInput): Promise<IBotRule> {
    const response = await apiClient.post('/admin/traffic/bot-rules', input);
    return (response.data as { rule: IBotRule }).rule;
}

/**
 * Replace a bot rule's editable fields. Its review status is kept.
 * @param id - The rule to change.
 * @param input - The new editable fields.
 * @returns The updated rule.
 */
export async function adminUpdateBotRule(id: string, input: IBotRuleInput): Promise<IBotRule> {
    const response = await apiClient.put(`/admin/traffic/bot-rules/${encodeURIComponent(id)}`, input);
    return (response.data as { rule: IBotRule }).rule;
}

/**
 * Delete a bot rule. Events it already labeled keep their label.
 * @param id - The rule to delete.
 */
export async function adminDeleteBotRule(id: string): Promise<void> {
    await apiClient.delete(`/admin/traffic/bot-rules/${encodeURIComponent(id)}`);
}

/**
 * Report what a set of conditions would have matched over a recent window,
 * without saving anything, so the operator can check a rule before relying on it.
 * @param conditions - The conditions to test.
 * @param days - Window length: 1, 7, or 30 days.
 * @returns The preview.
 */
export async function adminPreviewBotRule(conditions: IBotRuleConditions, days: number): Promise<IBotRulePreview> {
    const response = await apiClient.post('/admin/traffic/bot-rules/preview', { conditions, days });
    return (response.data as { preview: IBotRulePreview }).preview;
}

/**
 * List networks whose recent traffic looks automated but is still counted as
 * human, as starting points for new rules.
 * @returns Candidate networks, most cookies first.
 */
export async function adminGetBotRuleSuggestions(): Promise<IBotRuleSuggestion[]> {
    const response = await apiClient.get('/admin/traffic/bot-rules/suggestions');
    return (response.data as { suggestions?: IBotRuleSuggestion[] }).suggestions ?? [];
}

export async function adminGetGscStatus(): Promise<IGscStatus> {
    const response = await apiClient.get('/admin/users/analytics/gsc/status');
    return response.data as IGscStatus;
}

/**
 * Save GSC service account credentials (admin endpoint).
 *
 * Validates the JSON key and tests API access before saving.
 * @param serviceAccountJson - JSON string of Google service account key
 * @param siteUrl - GSC property URL (e.g., "https://tronrelic.com")
 * @returns Updated GSC status
 */
export async function adminSaveGscCredentials(serviceAccountJson: string,
    siteUrl: string
): Promise<IGscStatus> {
    const response = await apiClient.post(
        '/admin/users/analytics/gsc/credentials',
        { serviceAccountJson, siteUrl }
    );
    return response.data as IGscStatus;
}

/**
 * Remove stored GSC credentials (admin endpoint).
 * */
export async function adminRemoveGscCredentials(): Promise<void> {
    await apiClient.delete('/admin/users/analytics/gsc/credentials');
}

/**
 * Trigger on-demand GSC data fetch (admin endpoint).
 * @returns Number of rows fetched from GSC API
 */
export async function adminRefreshGscData(): Promise<{ rowsFetched: number }> {
    const response = await apiClient.post(
        '/admin/users/analytics/gsc/refresh',
        {}
    );
    return response.data as { rowsFetched: number };
}

/** How a GSC trend is bucketed. Long windows use weeks or months. */
export type GscGranularity = 'day' | 'week' | 'month';

/** One bucket of the GSC trend (clicks/impressions plus that bucket's top keywords). */
export interface IGscTrendBucket {
    /** First day of the bucket in `YYYY-MM-DD`; a week starts on Monday. */
    date: string;
    /** Site clicks in the bucket, anonymized queries included. */
    totalClicks: number;
    /** Site impressions in the bucket, anonymized queries included. */
    totalImpressions: number;
    /** True when any day in the bucket was not final at the last fetch, so its figures can still change. */
    preliminary: boolean;
    /** The bucket's top keywords by clicks. */
    keywords: IGscKeyword[];
}

/** The GSC trend over a window, with the bucket size the backend used. */
export interface IGscTrendResult {
    /** Inclusive window start (ISO-8601 UTC). */
    windowStart: string;
    /** Inclusive window end (ISO-8601 UTC). */
    windowEnd: string;
    /** Bucket size of `buckets`. */
    granularity: GscGranularity;
    /** Buckets oldest first, zero-filled. */
    buckets: IGscTrendBucket[];
}

/**
 * Aggregated GSC keywords plus the delay-shifted window actually covered.
 * GSC data lags ~3 days, so "7d" covers the 7 days ending ~3 days ago —
 * `windowStart`/`windowEnd` carry the true dates for display.
 */
export interface IGscKeywordsResult {
    /** Inclusive window start (ISO-8601 UTC). */
    windowStart: string;
    /** Inclusive window end (ISO-8601 UTC). */
    windowEnd: string;
    /** First day in the window (`YYYY-MM-DD`) Google has not finalized, or null when all are final. */
    firstIncompleteDate: string | null;
    /** Keywords sorted by clicks descending. */
    keywords: IGscKeyword[];
}

/**
 * Get aggregated GSC keywords for a lookback window (admin endpoint).
 * @param options - Window (default the latest 168 hours) and row limit
 * @returns Keywords sorted by clicks descending plus the covered window
 */
export async function adminGetGscKeywords(options?: IGscWindowParams & { limit?: number }
): Promise<IGscKeywordsResult> {
    const response = await apiClient.get('/admin/users/analytics/gsc/keywords', {
        params: options
    });
    const data = response.data as Partial<IGscKeywordsResult>;
    return {
        windowStart: data.windowStart ?? '',
        windowEnd: data.windowEnd ?? '',
        firstIncompleteDate: data.firstIncompleteDate ?? null,
        keywords: data.keywords ?? []
    };
}

/** One aggregated GSC landing page — search traffic the page drew over the window. */
export interface IGscPage {
    /** Landing page URL. */
    page: string;
    /** Total clicks (all queries, anonymized included). */
    clicks: number;
    /** Total impressions. */
    impressions: number;
    /** Average click-through rate (0-1). */
    ctr: number;
    /** Impression-weighted average position in search results. */
    position: number;
}

/**
 * Aggregated GSC pages plus the delay-shifted window actually covered — the
 * page-dimension counterpart to {@link IGscKeywordsResult}.
 */
export interface IGscPagesResult {
    /** Inclusive window start (ISO-8601 UTC). */
    windowStart: string;
    /** Inclusive window end (ISO-8601 UTC). */
    windowEnd: string;
    /** First day in the window (`YYYY-MM-DD`) Google has not finalized, or null when all are final. */
    firstIncompleteDate: string | null;
    /** Pages sorted by clicks descending. */
    pages: IGscPage[];
}

/**
 * Get aggregated GSC landing pages for a lookback window (admin endpoint).
 *
 * Backed by the page-dimension totals, which escape GSC's query anonymization,
 * so this reveals where clicks landed even when no keyword is attributable.
 * @param options - Window (default the latest 168 hours) and row limit
 * @returns Pages sorted by clicks descending plus the covered window
 */
export async function adminGetGscPages(options?: IGscWindowParams & { limit?: number }
): Promise<IGscPagesResult> {
    const response = await apiClient.get('/admin/users/analytics/gsc/pages', {
        params: options
    });
    const data = response.data as Partial<IGscPagesResult>;
    return {
        windowStart: data.windowStart ?? '',
        windowEnd: data.windowEnd ?? '',
        firstIncompleteDate: data.firstIncompleteDate ?? null,
        pages: data.pages ?? []
    };
}

/**
 * One aggregated GSC keyword→page pair — which page a query surfaced and how
 * much traffic that couple drew over the window.
 */
export interface IGscKeywordPage {
    /** Search query. */
    keyword: string;
    /** Landing page URL the query surfaced. */
    page: string;
    /** Total clicks for this keyword→page pair. */
    clicks: number;
    /** Total impressions for this keyword→page pair. */
    impressions: number;
    /** Average click-through rate (0-1). */
    ctr: number;
    /** Impression-weighted average position in search results. */
    position: number;
}

/**
 * Aggregated GSC keyword→page pairs plus the delay-shifted window covered — the
 * two-dimensional counterpart to {@link IGscKeywordsResult} and
 * {@link IGscPagesResult}, keeping both the query and the page it surfaced.
 */
export interface IGscKeywordPagesResult {
    /** Inclusive window start (ISO-8601 UTC). */
    windowStart: string;
    /** Inclusive window end (ISO-8601 UTC). */
    windowEnd: string;
    /** First day in the window (`YYYY-MM-DD`) Google has not finalized, or null when all are final. */
    firstIncompleteDate: string | null;
    /** Pairs sorted by clicks descending. */
    pairs: IGscKeywordPage[];
}

/**
 * Get aggregated GSC keyword→page pairs for a lookback window (admin endpoint).
 *
 * Backed by the raw query cache, the only rows carrying query and page
 * together, so it inherits GSC's low-volume-query anonymization the same way
 * the keyword panel does — its clicks will not fully reconcile with the
 * anonymization-immune page totals.
 * @param options - Window (default the latest 168 hours) and row limit
 * @returns Pairs sorted by clicks descending plus the covered window
 */
export async function adminGetGscKeywordPages(options?: IGscWindowParams & { limit?: number }
): Promise<IGscKeywordPagesResult> {
    const response = await apiClient.get('/admin/users/analytics/gsc/keyword-pages', {
        params: options
    });
    const data = response.data as Partial<IGscKeywordPagesResult>;
    return {
        windowStart: data.windowStart ?? '',
        windowEnd: data.windowEnd ?? '',
        firstIncompleteDate: data.firstIncompleteDate ?? null,
        pairs: data.pairs ?? []
    };
}

/**
 * Get the GSC click and impression trend for charting (admin endpoint).
 *
 * The backend picks the bucket size from the window's length when none is
 * given: days up to three months, weeks up to two years, months beyond.
 * @param window - The span to chart
 * @param topN - Max keywords per bucket (default 15)
 * @param granularity - Bucket size, or omit to let the backend choose
 * @returns Buckets oldest first plus the bucket size and window covered
 */
export async function adminGetGscKeywordTrend(window: IGscWindowParams,
    topN: number = 15,
    granularity?: GscGranularity
): Promise<IGscTrendResult> {
    const response = await apiClient.get('/admin/users/analytics/gsc/keywords-by-day', {
        params: { ...window, topN, granularity }
    });
    const data = response.data as Partial<IGscTrendResult>;
    return {
        windowStart: data.windowStart ?? '',
        windowEnd: data.windowEnd ?? '',
        granularity: data.granularity ?? 'day',
        buckets: data.buckets ?? []
    };
}

// ============================================================================
// Crawler Analytics API Functions
// ============================================================================

/** One bucket of a raw traffic aggregate (path/UA/country + row count). */
export interface ITrafficBucket {
    key: string | null;
    count: number;
}

/**
 * One day's per-bot-class row counts. `counts` is keyed by `bot_class`
 * (`human`, `search_engine`, `ai_crawler`, ...) with NULL rows folded into
 * `'unclassified'`.
 */
export interface IBotClassDailyPoint {
    /** Calendar day in `YYYY-MM-DD`. */
    day: string;
    /** Row count per bot class for the day. */
    counts: Record<string, number>;
}

/**
 * Get daily per-bot-class event counts for the crawler trend chart (admin
 * endpoint).
 * @param sinceHours - Lookback window in hours (default 168 = 7d)
 * @returns Daily points oldest first plus the ClickHouse availability flag
 */
export async function adminGetBotTrend(sinceHours: number = 168
): Promise<{ points: IBotClassDailyPoint[]; clickhouseEnabled: boolean }> {
    const response = await apiClient.get('/admin/users/traffic/bot-trend', {
        params: { sinceHours }
    });
    return response.data as { points: IBotClassDailyPoint[]; clickhouseEnabled: boolean };
}

/**
 * Get the top paths hit by one bot class (admin endpoint) — "which pages do
 * AI crawlers actually fetch".
 * @param botClass - Bot class to filter on (e.g. `'ai_crawler'`)
 * @param options - Lookback window and row limit
 * @returns Path buckets ordered by hit count
 */
export async function adminGetBotPaths(botClass: string,
    options?: { sinceHours?: number; limit?: number }
): Promise<{ buckets: ITrafficBucket[]; clickhouseEnabled: boolean }> {
    const response = await apiClient.get('/admin/users/traffic/bot-paths', {
        params: { botClass, ...options }
    });
    return response.data as { buckets: ITrafficBucket[]; clickhouseEnabled: boolean };
}

// ============================================================================
// Redirect Management API Functions
// ============================================================================

/**
 * An admin-managed URL redirect rule. Mirrors the backend `IRedirectRuleAdmin`
 * shape returned by the redirect management endpoints (the four match/issue
 * fields plus id, enabled flag, notes, and ISO timestamps for the table).
 */
export interface IRedirectRuleAdmin {
    /** Rule id (hex string); the handle edits/deletes address. */
    id: string;
    /** Source path to match, root-relative. */
    pattern: string;
    /** True matches `pattern` and any sub-path; false is exact. */
    isPrefix: boolean;
    /** Destination path, root-relative. */
    destination: string;
    /** True issues a 301 (permanent); false a 302 (temporary). */
    permanent: boolean;
    /** Whether the rule is currently served to the edge middleware. */
    enabled: boolean;
    /** Optional operator annotation recording why the redirect exists. */
    notes?: string;
    /** ISO-8601 creation timestamp. */
    createdAt: string;
    /** ISO-8601 last-update timestamp. */
    updatedAt: string;
}

/**
 * Editable fields when creating or patching a redirect rule. Booleans are
 * optional so the backend can default a simple legacy→new mapping to
 * prefix/permanent/enabled.
 */
export interface IRedirectRuleInput {
    /** Source path to match. */
    pattern: string;
    /** Destination path. */
    destination: string;
    /** Prefix vs exact match; backend defaults to true. */
    isPrefix?: boolean;
    /** 301 vs 302; backend defaults to true. */
    permanent?: boolean;
    /** Active flag; backend defaults to true. */
    enabled?: boolean;
    /** Optional operator annotation. */
    notes?: string;
}

/**
 * List every redirect rule (enabled and disabled) for the management table.
 *
 * @returns All rules, newest first.
 */
export async function adminListRedirects(): Promise<IRedirectRuleAdmin[]> {
    const response = await apiClient.get('/admin/redirects');
    return (response.data as { rules: IRedirectRuleAdmin[] }).rules ?? [];
}

/**
 * Create a redirect rule.
 *
 * @param input - The rule fields; omitted booleans default server-side.
 * @returns The created rule.
 */
export async function adminCreateRedirect(input: IRedirectRuleInput): Promise<IRedirectRuleAdmin> {
    const response = await apiClient.post('/admin/redirects', input);
    return response.data as IRedirectRuleAdmin;
}

/**
 * Patch a redirect rule (e.g. toggle `enabled`, retarget `destination`).
 *
 * @param id - The rule id.
 * @param patch - Fields to change.
 * @returns The updated rule.
 */
export async function adminUpdateRedirect(id: string, patch: Partial<IRedirectRuleInput>): Promise<IRedirectRuleAdmin> {
    const response = await apiClient.patch(`/admin/redirects/${id}`, patch);
    return response.data as IRedirectRuleAdmin;
}

/**
 * Delete a redirect rule.
 *
 * @param id - The rule id.
 */
export async function adminDeleteRedirect(id: string): Promise<void> {
    await apiClient.delete(`/admin/redirects/${id}`);
}

/** One time bucket of the redirect-hit trend series. Mirrors the backend shape. */
export interface IRedirectTrendPoint {
    /** Bucket start — ISO-8601 UTC for hour buckets, `YYYY-MM-DD` for days. */
    bucket: string;
    /** Redirects served in the bucket (honors the humans-only filter). */
    hits: number;
}

/** One redirect rule's hit total within the window, for the per-pattern table. */
export interface IRedirectPatternStat {
    /** The rule's source pattern. */
    pattern: string;
    /** The rule's most-recent destination in the window. */
    destination: string;
    /** True when the most-recent hit was a 301 (permanent) rather than a 302. */
    permanent: boolean;
    /** Redirects served for this pattern in the window (honors the humans-only filter). */
    hits: number;
}

/**
 * Windowed redirect analytics for the Redirects tab. Mirrors the backend
 * `IRedirectAnalytics`: a headline total with a human/bot split, a zero-filled
 * hits-over-time series, and a per-pattern breakdown.
 */
export interface IRedirectAnalytics {
    /** Bucket size — hourly for windows ≤ 48h, daily otherwise. */
    granularity: 'hour' | 'day';
    /** Redirects served in the window (humans-only when the bot filter is on). */
    total: number;
    /** Human-classified redirects in the window (always unfiltered). */
    humanTotal: number;
    /** Bot-classified redirects in the window (always unfiltered). */
    botTotal: number;
    /** Zero-filled per-bucket hit counts, oldest first. */
    series: IRedirectTrendPoint[];
    /** Per-pattern hit totals, most-hit first. */
    byPattern: IRedirectPatternStat[];
}

/**
 * Get windowed redirect-hit analytics for the Redirects tab. Accepts the same
 * period/custom-range/bot-filter vocabulary as the other aggregate reads.
 *
 * @param period - Preset window; ignored when `customRange` is supplied.
 * @param customRange - Explicit ISO date range overriding `period`.
 * @param excludeBots - Restrict the series and per-pattern counts to humans.
 * @returns The redirect analytics payload.
 */
export async function adminGetRedirectAnalytics(
    period: AnalyticsPeriod = '7d',
    customRange?: ICustomDateRange,
    excludeBots?: boolean
): Promise<IRedirectAnalytics> {
    const params = { ...(customRange ? customRange : { period }), ...(excludeBots ? { bots: 'exclude' } : {}) };
    const response = await apiClient.get('/admin/redirects/analytics', { params });
    return response.data as IRedirectAnalytics;
}

// ============================================================================
// Goals
// ============================================================================

/**
 * One goal's totals for the window. Mirrors the backend
 * `ITrafficGoalSummaryRow`: a goal is a visitor action another component
 * reports through the `'traffic-goals'` service, such as a click on a link
 * to a rental market.
 */
export interface ITrafficGoalSummary {
    /** The goal name, such as `resource-markets:outbound-click`. */
    goal: string;
    /** Every goal event in the window, anonymous ones included. */
    events: number;
    /** Distinct visitors who reached it, by the dashboard's Visitor rule. */
    visitors: number;
    /** Events with no tid: visitors without analytics consent or without a cookie. */
    unattributedEvents: number;
    /** Property keys the goal carried in the window, for the breakdown picker. */
    propertyKeys: string[];
}

/** One value of one goal property. `value` is null for events that did not set it. */
export interface ITrafficGoalPropertyBucket {
    value: string | null;
    events: number;
    visitors: number;
}

/** One time bucket of a goal's trend. Mirrors the backend `ITrafficGoalTrendPoint`. */
export interface ITrafficGoalTrendPoint {
    /** Bucket start: ISO-8601 UTC for an hour bucket, `YYYY-MM-DD` for a day. */
    bucket: string;
    /** Goal events in the bucket, anonymous ones included. */
    events: number;
    /** Distinct visitors who reached the goal in the bucket; not additive across buckets. */
    visitors: number;
}

/** One goal over time. Mirrors the backend `ITrafficGoalTrend`. */
export interface ITrafficGoalTrend {
    /** Hourly for windows of 48 hours or less, daily otherwise. */
    granularity: 'hour' | 'day';
    /** One zero-filled point per bucket, oldest first; empty when the read failed. */
    series: ITrafficGoalTrendPoint[];
}

/** Which session attribute a goal is attributed by. */
export type GoalAttributionDimension = 'source' | 'landing-page';

/**
 * Why a goal event landed in its attribution bucket: credited to its
 * session, or one of the three buckets for goals with no session source.
 */
export type GoalAttributionKind = 'session' | 'unattributed' | 'no-session' | 'resumed-session';

/** One attribution bucket. Mirrors the backend `ITrafficGoalAttributionBucket`. */
export interface ITrafficGoalAttributionBucket {
    /** Source or landing path for a `session` bucket, else the label of its kind. */
    key: string;
    kind: GoalAttributionKind;
    events: number;
    visitors: number;
    /** Distinct sessions the goal happened in; 0 outside `session` buckets. */
    sessions: number;
    /** Acquisition channel of a source bucket, else null. */
    channel: string | null;
}

/** Window and bot-filter options shared by the goal reads, as the global picker supplies them. */
export interface IGoalReadOptions {
    period: AnalyticsPeriod;
    customRange?: ICustomDateRange;
    excludeBots?: boolean;
}

/**
 * Build the query parameters every goal read and the page flow read send: the
 * custom range when one is set, else the preset period, plus the bot filter.
 *
 * @param options - The window and bot filter from the page's global controls.
 * @returns Query parameters for the analytics router.
 */
function goalWindowParams(options: IGoalReadOptions): Record<string, string> {
    return {
        ...(options.customRange ? { ...options.customRange } : { period: options.period }),
        ...(options.excludeBots ? { bots: 'exclude' } : {})
    };
}

/**
 * List every goal reached in the window with its events and visitors.
 *
 * @param options - Window and bot filter.
 * @returns One row per goal, most events first.
 */
export async function adminGetGoals(options: IGoalReadOptions): Promise<ITrafficGoalSummary[]> {
    const response = await apiClient.get('/admin/users/analytics/goals', { params: goalWindowParams(options) });
    return (response.data as { data?: ITrafficGoalSummary[] }).data ?? [];
}

/**
 * Break one goal down by the values of one of its properties.
 *
 * @param goal - The goal name.
 * @param key - The property key, one of the goal's `propertyKeys`.
 * @param options - Window and bot filter.
 * @returns One bucket per value, most events first.
 */
export async function adminGetGoalProperties(goal: string, key: string, options: IGoalReadOptions): Promise<ITrafficGoalPropertyBucket[]> {
    const response = await apiClient.get('/admin/users/analytics/goals/properties', {
        params: { ...goalWindowParams(options), goal, key }
    });
    return (response.data as { data?: ITrafficGoalPropertyBucket[] }).data ?? [];
}

/**
 * Read one goal's events and visitors per hour or per day across the window.
 *
 * @param goal - The goal name.
 * @param options - Window and bot filter.
 * @returns The bucket size and the zero-filled series.
 */
export async function adminGetGoalTrend(goal: string, options: IGoalReadOptions): Promise<ITrafficGoalTrend> {
    const response = await apiClient.get('/admin/users/analytics/goals/trend', {
        params: { ...goalWindowParams(options), goal }
    });
    return (response.data as { data?: ITrafficGoalTrend }).data ?? { granularity: 'day', series: [] };
}

/**
 * Attribute one goal to the session it happened in, by that session's
 * source or landing page.
 *
 * @param goal - The goal name.
 * @param by - Group by session source or by landing page.
 * @param options - Window and bot filter.
 * @returns Session buckets by events, then the buckets for goals with no session source.
 */
export async function adminGetGoalAttribution(
    goal: string,
    by: GoalAttributionDimension,
    options: IGoalReadOptions
): Promise<ITrafficGoalAttributionBucket[]> {
    const response = await apiClient.get('/admin/users/analytics/goals/attribution', {
        params: { ...goalWindowParams(options), goal, by }
    });
    return (response.data as { data?: ITrafficGoalAttributionBucket[] }).data ?? [];
}

// ============================================================================
// Page flow
// ============================================================================

/**
 * Read where the sessions that viewed one page went next, for the Page flow
 * panel on the Analytics tab.
 *
 * The backend normalizes `path` with `normalizePageFlowPath` and answers 400
 * for a value that cannot name a stored path, so the caller should run the
 * same check first and show the problem beside the field instead.
 *
 * @param path - The page to follow, such as `/` or `/resource-markets`.
 * @param scope - `entry` follows sessions that started on the page, `any` every session that viewed it.
 * @param options - Window and bot filter from the page's global controls, plus the row cap for each list.
 * @returns The page flow: totals, next pages, reached pages, and goals.
 */
export async function adminGetPageFlow(
    path: string,
    scope: PageFlowScope,
    options: IGoalReadOptions & { limit?: number }
): Promise<IPageFlow> {
    const response = await apiClient.get('/admin/users/analytics/page-flow', {
        params: {
            ...goalWindowParams(options),
            path,
            scope,
            ...(options.limit ? { limit: String(options.limit) } : {})
        }
    });
    const empty: IPageFlow = { path, scope, sessions: 0, visitors: 0, exits: 0, next: [], reached: [], goals: [] };
    return (response.data as { data?: IPageFlow }).data ?? empty;
}

// ============================================================================
// AI Tools (registry proxy)
// ============================================================================

/**
 * One traffic AI tool as reported by the core registry proxy.
 *
 * Mirrors the core `IAiToolInfo` shape. Redeclared here rather than imported
 * from the types package because this client is frontend-only and the fields
 * the AI tab renders are a stable subset — `capability` is optional because a
 * legacy tool may predate the classification requirement.
 */
export interface IAiToolSummary {
    name: string;
    description: string;
    enabled: boolean;
    provider: string;
    inputSchema?: unknown;
    inputExamples?: Array<Record<string, unknown>>;
    capability?: {
        sideEffect?: string;
        sensitivity?: string;
        reversible?: boolean;
        spendsMoney?: boolean;
        surfacesUntrustedContent?: boolean;
        forcesCuratorReview?: boolean;
    };
}

/**
 * List the traffic module's own AI tools with their live enabled state.
 *
 * @returns This module's registered tools, empty when none are registered.
 */
export async function adminGetTrafficAiTools(): Promise<IAiToolSummary[]> {
    const response = await apiClient.get('/admin/users/analytics/ai-tools');
    return (response.data as { tools?: IAiToolSummary[] }).tools ?? [];
}

/**
 * Enable or disable one traffic AI tool.
 *
 * The enabled state lives in the core registry, so this is the same switch the
 * `/system/ai-tools` Registry tab flips — not a traffic-local copy.
 *
 * @param name - Tool name to toggle.
 * @param enabled - Target enabled state.
 * @returns The updated tool as the registry now reports it.
 */
export async function adminSetTrafficAiToolEnabled(name: string, enabled: boolean): Promise<IAiToolSummary | undefined> {
    const response = await apiClient.patch(`/admin/users/analytics/ai-tools/${encodeURIComponent(name)}`, { enabled });
    return (response.data as { tool?: IAiToolSummary }).tool;
}
