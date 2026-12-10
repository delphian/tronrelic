/**
 * Tests for the traffic module's AI tool registrations.
 *
 * Two concerns dominate here. First, privacy: the new-visitor tool must strip
 * the tid and subnet hash before any row reaches a model — that projection is
 * the entire reason the tool is safe to expose, so a regression must fail the
 * suite loudly rather than silently widen the surface. Second, input handling:
 * the schema is a hint to the model, not a guarantee, so every handler must
 * reject malformed arguments with a message the model can correct from.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { IAiTool, IAiToolRegistry, IServiceRegistry, ISystemLogService } from '@/types';
import { registerTrafficAiTools, listOwnAiTools, AI_TOOL_NAMES, PROVIDER_ID } from '../ai-tools.js';
import type { GscService } from '../services/gsc.service.js';
import type { GscWindowRequest } from '../services/GscWindowRequest.js';
import type { IGscQueryRankedReadOptions, IGscRankedReadOptions } from '../services/IGscArchive.js';
import type { RedirectService } from '../services/redirect.service.js';
import type { TrafficService } from '../services/traffic.service.js';

/**
 * Build a TrafficService double whose reads return recognizable sentinels, so a
 * handler that calls the wrong service method fails on the returned shape.
 *
 * @returns A partial TrafficService cast to the full type for injection.
 */
function createTrafficServiceStub() {
    return {
        isEnabled: vi.fn(() => true),
        getOverviewTrend: vi.fn(async () => ({ current: { visitors: 10 } })),
        getLiveVisitorCount: vi.fn(async () => 3),
        getEngagementMetrics: vi.fn(async () => ({ bounceRate: 0.4 })),
        getTrafficSources: vi.fn(async () => [{ source: 'google.com', visitors: 5, count: 9 }]),
        getTrafficSourceDetails: vi.fn(async () => ({ landingPages: [] })),
        getTopLandingPages: vi.fn(async () => [{ path: '/', visitors: 4, count: 7 }]),
        // Params declared so the pages tests can assert the prefix and limit
        // the handler passes through.
        getTopPages: vi.fn(async (_range: unknown, _limit: number, _excludeBots: boolean, _pathPrefix?: string) => ({
            buckets: [{ path: '/zh/resource-markets', visitors: 8, count: 12 }],
            totals: { visitors: 40, pageviews: 70, paths: 21 }
        })),
        getGeoDistribution: vi.fn(async () => [{ country: 'US', visitors: 2, count: 2 }]),
        getDeviceBreakdown: vi.fn(async () => [{ device: 'desktop', visitors: 6, count: 8 }]),
        getCampaignPerformance: vi.fn(async () => [{ campaign: 'spring', visitors: 1, count: 1 }]),
        getBinaryConversionFunnel: vi.fn(async () => ({ distinctVisitors: 10, converted: 2, conversionRate: 0.2 })),
        getActiveAccountIds: vi.fn(async () => ['account-1']),
        countTidsForUsers: vi.fn(async () => 1),
        getRetention: vi.fn(async () => [{ day: 1, visitors: 3 }]),
        getDailyVisitors: vi.fn(async () => [{ day: '2026-07-01', visitors: 3 }]),
        getBotClassBreakdown: vi.fn(async () => [{ botClass: 'ai_crawler', count: 12 }]),
        getBotClassTimeSeries: vi.fn(async () => [{ day: '2026-07-01', ai_crawler: 4 }]),
        getBotOtherUserAgents: vi.fn(async () => [{ userAgent: 'weird-bot/1.0', count: 3 }]),
        getPathsByBotClass: vi.fn(async () => [{ path: '/tools', count: 5 }]),
        getTopPaths: vi.fn(async () => [{ key: '/markets', count: 41 }]),
        getTopCountries: vi.fn(async () => [{ key: 'US', count: 33 }]),
        getRedirectAnalytics: vi.fn(async () => ({ total: 7, patterns: [] })),
        // Params declared so the per-event tests can assert on the filter,
        // window, and paging the handler passes through.
        listTrafficEvents: vi.fn(async (_range: unknown, _filter: unknown, _limit: number, _offset: number, _order?: string) => ({
            rows: [{ timestamp: '2026-10-17T05:38:56.000Z', eventType: 'page', ipHash: 'e0d716babf000000' }],
            hasMore: false
        })),
        getTrafficEventSources: vi.fn(async (_range: unknown, _filter: unknown, _groupBy: string, _limit: number) => [
            { key: 'e0d716babf000000', events: 12, pageEvents: 6, distinctTids: 2 }
        ]),
        // Goal reads, with params declared so the goal tests can assert what
        // the handlers pass through.
        getGoalSummary: vi.fn(async (_range: unknown, _excludeBots: boolean, _limit: number, _goal?: string) => [
            { goal: 'resource-markets:outbound-click', events: 9, visitors: 4, unattributedEvents: 2, propertyKeys: ['market'] }
        ]),
        getGoalPropertyBreakdown: vi.fn(async (_range: unknown, _goal: string, _key: string, _excludeBots: boolean, _limit: number) => [
            { value: 'tronsave', events: 5, visitors: 3 }
        ]),
        getGoalAttribution: vi.fn(async (_range: unknown, _goal: string, _dimension: string, _excludeBots: boolean, _limit: number) => [
            { key: 'google.com', kind: 'session', events: 4, visitors: 3, sessions: 3, channel: 'organic' },
            { key: '(unattributed)', kind: 'unattributed', events: 2, visitors: 0, sessions: 0, channel: null }
        ]),
        listGoalEvents: vi.fn(async (_range: unknown, _filter: unknown, _goal: string | undefined, _limit: number, _offset: number, _order?: string) => ({
            rows: [{ timestamp: '2026-10-17T05:40:00.000Z', goal: 'resource-markets:outbound-click', tid: null }],
            hasMore: false
        })),
        // Params declared so the page flow tests can assert the path, scope,
        // and limit the handler passes through.
        getPageFlow: vi.fn(async (_range: unknown, path: string, scope: string, _excludeBots: boolean, _limit: number) => ({
            path,
            scope,
            sessions: 70,
            visitors: 55,
            exits: 47,
            next: [{ path: '/resource-markets', sessions: 10, visitors: 6 }],
            reached: [{ path: '/resource-markets', sessions: 13, visitors: 9 }],
            goals: [{ goal: 'resource-markets:outbound-click', events: 10, sessions: 6, visitors: 5 }]
        })),
        getNewVisitors: vi.fn(async () => ({
            total: 1,
            visitors: [{
                userId: 'tid-abc123',
                firstSeen: '2026-07-01T00:00:00.000Z',
                lastSeen: '2026-07-01T00:05:00.000Z',
                country: 'US',
                referrerDomain: 'google.com',
                landingPage: '/',
                device: 'desktop',
                utm: null,
                searchKeyword: 'tron energy',
                sessionsCount: 1,
                pageViews: 2,
                subnetHash: 'deadbeefdeadbeef'
            }]
        }))
    };
}

/**
 * Build a GscService double returning per-view sentinels.
 *
 * @returns A partial GscService cast to the full type for injection.
 */
function createGscServiceStub() {
    return {
        // Options declared so tests can assert the sort, paging, and filters
        // the handler passes through.
        getKeywords: vi.fn(async (_window: GscWindowRequest, _options?: IGscQueryRankedReadOptions) => ({
            keywords: [{ query: 'tron energy', clicks: 4 }],
            total: 1
        })),
        getPages: vi.fn(async (_window: GscWindowRequest, _options?: IGscRankedReadOptions) => ({
            pages: [{ page: '/', clicks: 9 }],
            total: 1
        })),
        // Options declared so a test can assert the handler passes a row cap:
        // the service treats an omitted limit as "every pair", which the admin
        // panel wants and a context window cannot absorb.
        getKeywordPagePairs: vi.fn(async (_window: GscWindowRequest, _options?: IGscQueryRankedReadOptions) => ({
            pairs: [{ keyword: 'tron energy', page: '/tools/energy', clicks: 4 }],
            total: 1
        })),
        // Thirty buckets of twenty keywords each, so a test can assert the
        // handler trims them to the total budget.
        getKeywordTrend: vi.fn(async (_window: GscWindowRequest, topN: number, _granularity?: string) => ({
            granularity: 'day',
            buckets: Array.from({ length: 30 }, (_unused, i) => ({
                date: `2026-10-${String(i + 1).padStart(2, '0')}`,
                keywords: Array.from({ length: topN }, (_kw, k) => ({ keyword: `kw${k}`, clicks: topN - k }))
            }))
        })),
        // Params declared so a test can assert the keyword, window, match
        // mode, and granularity the handler passes through.
        getKeywordHistory: vi.fn(async (_keyword: string, _window: GscWindowRequest, _match?: string, _granularity?: string) => ({ days: [] })),
        getStatus: vi.fn(async () => ({ configured: true }))
    };
}

/**
 * Build a RedirectService double for the redirect tool's rule-inventory view.
 *
 * Carries one enabled and one disabled rule so a test can assert the handler
 * reports the enabled count rather than conflating it with the total.
 *
 * @returns A partial RedirectService cast to the full type for injection.
 */
function createRedirectServiceStub() {
    return {
        listRules: vi.fn(async () => [
            { id: 'r1', pattern: '/old', destination: '/new', isPrefix: true, permanent: true, enabled: true },
            { id: 'r2', pattern: '/retired', destination: '/', isPrefix: false, permanent: true, enabled: false }
        ])
    };
}

/**
 * Capture the tools a `registerTrafficAiTools` call registers, by driving the
 * service-registry watch synchronously with a stub registry.
 *
 * @param gscStub - Optional GscService double, so a caller can assert on the
 *                  arguments the handlers pass it. Defaults to a fresh stub.
 * @param seededServices - Optional services the registry `get()` resolves, keyed
 *                         by name. Defaults to none, which exercises the
 *                         graceful identity-absent path.
 * @param trafficStub - Optional TrafficService double, so a caller can shape a
 *                      read's return — a wide trend series, for instance — that
 *                      the default sentinel stub deliberately keeps small.
 */
function registerAndCapture(
    gscStub: ReturnType<typeof createGscServiceStub> = createGscServiceStub(),
    seededServices: Record<string, unknown> = {},
    trafficStub: ReturnType<typeof createTrafficServiceStub> = createTrafficServiceStub()
): { tools: Map<string, IAiTool>; registry: IAiToolRegistry } {
    const tools = new Map<string, IAiTool>();
    const registry = {
        registerTool: vi.fn((tool: IAiTool) => { tools.set(tool.name, tool); }),
        unregisterTool: vi.fn(() => true),
        listTools: vi.fn(() => [...tools.values()]),
        getEnabledTools: vi.fn(() => [...tools.values()]),
        getEnabledToolDeclarations: vi.fn(() => []),
        getTool: vi.fn((name: string) => tools.get(name)),
        listToolInfo: vi.fn(() => [...tools.values()].map(tool => ({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema,
            capability: tool.capability,
            enabled: true,
            provider: PROVIDER_ID
        }))),
        resolveAllowlist: vi.fn(() => ({ resolved: [], missing: [] })),
        setEnabled: vi.fn(async () => true)
    } as unknown as IAiToolRegistry;

    const serviceRegistry = {
        watch: vi.fn((_name: string, handlers: { onAvailable: (svc: IAiToolRegistry) => void }) => {
            handlers.onAvailable(registry);
            return () => undefined;
        }),
        // Identity absent by default — exercises the graceful path where the
        // funnel's acquisition stage reads 0 and the site-wide account block
        // reads null instead of failing the whole read.
        get: vi.fn((name: string) => seededServices[name])
    } as unknown as IServiceRegistry;

    const logger = { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() } as unknown as ISystemLogService;

    registerTrafficAiTools(
        serviceRegistry,
        trafficStub as unknown as TrafficService,
        gscStub as unknown as GscService,
        createRedirectServiceStub() as unknown as RedirectService,
        [],
        logger
    );

    return { tools, registry };
}

describe('traffic AI tools', () => {
    let tools: Map<string, IAiTool>;
    let registry: IAiToolRegistry;

    beforeEach(() => {
        ({ tools, registry } = registerAndCapture());
    });

    describe('registration', () => {
        it('registers all nine tools under the traffic provider id', () => {
            expect([...tools.keys()].sort()).toEqual(Object.values(AI_TOOL_NAMES).sort());
        });

        it('classifies every tool as a read with no spend', () => {
            for (const tool of tools.values()) {
                expect(tool.capability?.sideEffect).toBe('read');
                expect(tool.capability?.spendsMoney).toBeFalsy();
            }
        });

        it('declares untrusted content on the tools that surface third-party text', () => {
            expect(tools.get(AI_TOOL_NAMES.crawlers)?.capability?.surfacesUntrustedContent).toBe(true);
            expect(tools.get(AI_TOOL_NAMES.seo)?.capability?.surfacesUntrustedContent).toBe(true);
            expect(tools.get(AI_TOOL_NAMES.newVisitors)?.capability?.surfacesUntrustedContent).toBe(true);
            // The breakdown tool returns utm_* and path verbatim on its
            // campaigns / landing-pages / source-drill-down branches, and both
            // arrive as arbitrary strings on the public ingestion endpoints.
            expect(tools.get(AI_TOOL_NAMES.breakdown)?.capability?.surfacesUntrustedContent).toBe(true);
            // Every overview trend bucket carries topPaths/topSources/topCountries,
            // so the headline tool is an untrusted surface too despite its KPIs
            // being pure aggregates.
            expect(tools.get(AI_TOOL_NAMES.overview)?.capability?.surfacesUntrustedContent).toBe(true);
        });

        it('exposes no tool backed by the per-subject clickstream reads', async () => {
            // The stubs deliberately omit getVisitors/getPageHits, so any
            // handler reaching for one throws rather than quietly returning a
            // browsing trail. Driving every zero-required-arg handler proves
            // none of them does. getVisitors carries the same re-identification
            // risk the retired getPageActivity did — it is per-tid, and a tid
            // that logged in carries an account id.
            const trafficStub = createTrafficServiceStub();
            expect(trafficStub).not.toHaveProperty('getVisitors');
            expect(trafficStub).not.toHaveProperty('getPageHits');

            await expect(tools.get(AI_TOOL_NAMES.overview)!.handler({})).resolves.toBeDefined();
            await expect(tools.get(AI_TOOL_NAMES.audience)!.handler({})).resolves.toBeDefined();
            await expect(tools.get(AI_TOOL_NAMES.newVisitors)!.handler({})).resolves.toBeDefined();
            await expect(tools.get(AI_TOOL_NAMES.redirects)!.handler({})).resolves.toBeDefined();
        });

        it('warns the model that new-visitor rows cannot be correlated to a person', () => {
            expect(tools.get(AI_TOOL_NAMES.newVisitors)!.description).toMatch(/CANNOT be correlated/);
        });

        it('describes sources and landing pages as session-scoped, not first-touch', () => {
            // The reads moved to session scope (derivedSessionsSql +
            // sessionSourceExpr) while the description still claimed first-touch,
            // so the model explained returning-visitor attribution backwards —
            // the exact opposite of the dashboard tooltip over the same numbers.
            const description = tools.get(AI_TOOL_NAMES.breakdown)!.description;
            expect(description).toMatch(/SESSION-SCOPED/);
            expect(description).not.toMatch(/Sources, landing pages, and campaigns are FIRST-TOUCH/);
            // Campaigns must stay described as first-touch: it is the one read
            // that still is, because ad tagging exists only on the first touch.
            expect(description).toMatch(/"campaigns" is the one FIRST-TOUCH dimension/);
        });

        it('labels each breakdown response with the attribution its buckets carry', async () => {
            const breakdown = tools.get(AI_TOOL_NAMES.breakdown)!;
            const sources = await breakdown.handler({ dimension: 'sources' }) as { attribution: string };
            const landing = await breakdown.handler({ dimension: 'landing-pages' }) as { attribution: string };
            const campaigns = await breakdown.handler({ dimension: 'campaigns' }) as { attribution: string };
            const geo = await breakdown.handler({ dimension: 'geo' }) as { attribution: string };

            expect(sources.attribution).toBe('session-scoped');
            expect(landing.attribution).toBe('session-scoped');
            expect(campaigns.attribution).toBe('first-touch');
            expect(geo.attribution).toBe('in-window');
        });
    });

    describe('window vocabulary', () => {
        it('accepts the dashboard 90d preset on the date-range reads', async () => {
            const result = await tools.get(AI_TOOL_NAMES.overview)!.handler({ period: '90d' }) as { period: string };
            expect(result.period).toBe('90d');
        });

        it('holds the crawler reads to their 30d ceiling', async () => {
            // Crawlers take a sinceHours the REST layer clamps to 720 and their
            // tab picker stops at 30d, so 90d is a window no panel can
            // reproduce and a far heavier scan than any of them issues.
            await expect(tools.get(AI_TOOL_NAMES.crawlers)!.handler({ view: 'summary', period: '90d' }))
                .rejects.toThrow(/must be one of/);
        });

        it('lets the SEO tool read the whole archived history', async () => {
            // Search Console data is kept permanently, so the tool must reach
            // past the 30 days the raw-row reads stop at.
            const gsc = createGscServiceStub();
            const { tools: built } = registerAndCapture(gsc);
            const seo = built.get(AI_TOOL_NAMES.seo)!;

            await seo.handler({ view: 'keywords', period: '365d' });
            await seo.handler({ view: 'keywords', period: 'all' });
            const custom = await seo.handler({ view: 'keywords', startDate: '2025-03-01', endDate: '2025-03-31', period: '7d' }) as { period: string };

            expect(gsc.getKeywords.mock.calls.map(([window]) => window)).toEqual([
                { kind: 'period', hours: 8760 },
                { kind: 'all' },
                { kind: 'range', startDate: '2025-03-01', endDate: '2025-03-31' }
            ]);
            expect(custom.period).toBe('custom');
        });

        it('rejects a half-supplied or malformed SEO date range instead of falling back to a preset', async () => {
            const seo = tools.get(AI_TOOL_NAMES.seo)!;
            await expect(seo.handler({ view: 'keywords', startDate: '2025-03-01' })).rejects.toThrow(/startDate and endDate/);
            await expect(seo.handler({ view: 'keywords', startDate: '2025-02-30', endDate: '2025-03-31' })).rejects.toThrow(/YYYY-MM-DD/);
            await expect(seo.handler({ view: 'keywords', startDate: '2025-04-01', endDate: '2025-03-01' })).rejects.toThrow(/after/);
            await expect(seo.handler({ view: 'keywords', period: '2y' })).rejects.toThrow(/must be one of/);
        });

        it('resolves an explicit custom range and echoes its true boundaries', async () => {
            const result = await tools.get(AI_TOOL_NAMES.overview)!.handler({
                startDate: '2026-03-01T00:00:00.000Z',
                endDate: '2026-03-15T23:59:59.000Z'
            }) as { period: string; windowStart: string; windowEnd: string };

            expect(result.period).toBe('custom');
            expect(result.windowStart).toBe('2026-03-01T00:00:00.000Z');
            expect(result.windowEnd).toBe('2026-03-15T23:59:59.000Z');
        });

        it('rejects a half-specified or inverted custom range instead of silently defaulting', async () => {
            // The REST layer degrades a bad range to its default window, which is
            // harmless for a browser but not here: a model that asked for March
            // and quietly received the last 24 hours narrates the wrong window.
            await expect(tools.get(AI_TOOL_NAMES.overview)!.handler({ startDate: '2026-03-01T00:00:00Z' }))
                .rejects.toThrow(/must be supplied together/);
            await expect(tools.get(AI_TOOL_NAMES.overview)!.handler({
                startDate: '2026-03-15T00:00:00Z',
                endDate: '2026-03-01T00:00:00Z'
            })).rejects.toThrow(/must not be later than/);
            await expect(tools.get(AI_TOOL_NAMES.overview)!.handler({
                startDate: 'last tuesday',
                endDate: 'today'
            })).rejects.toThrow(/ISO-8601/);
        });

        it('caps a custom span at the widest preset instead of leaving it unbounded', async () => {
            // Without this the preset budget is decorative: the reads behind
            // overview and audience scale linearly with the span, so a decade-wide
            // custom range costs far more than any window the model could name.
            await expect(tools.get(AI_TOOL_NAMES.overview)!.handler({
                startDate: '2015-01-01T00:00:00Z',
                endDate: '2026-08-06T00:00:00Z'
            })).rejects.toThrow(/at most 90 days/);
            await expect(tools.get(AI_TOOL_NAMES.audience)!.handler({
                startDate: '2026-01-01T00:00:00Z',
                endDate: '2026-08-06T00:00:00Z'
            })).rejects.toThrow(/at most 90 days/);
        });

        it('admits a custom span sitting exactly on the 90-day ceiling', async () => {
            // The boundary is inclusive: 90 days is a window the model can already
            // request by name, so rejecting the identical explicit range would be
            // arbitrary.
            const result = await tools.get(AI_TOOL_NAMES.overview)!.handler({
                startDate: '2026-01-01T00:00:00.000Z',
                endDate: '2026-04-01T00:00:00.000Z'
            }) as { period: string };
            expect(result.period).toBe('custom');
        });

        it('drops per-bucket detail once the trend series outgrows the bucket budget', async () => {
            // Capping the input span bounds the bucket COUNT, not the payload:
            // every window over 48h is daily-bucketed and each point carries its
            // own top three paths, countries, and sources, so 90d would ship
            // hundreds of nested objects into the context window.
            const wide = createTrafficServiceStub();
            wide.getOverviewTrend = vi.fn(async () => ({
                current: { visitors: 10 },
                series: Array.from({ length: 91 }, (_, day) => ({
                    bucket: `2026-05-${String((day % 28) + 1).padStart(2, '0')}`,
                    visitors: day,
                    pageviews: day * 2,
                    topPaths: [{ path: '/markets', hits: 3 }],
                    topCountries: [{ country: 'US', hits: 2 }],
                    topSources: [{ source: 'google.com', hits: 1 }]
                }))
            })) as typeof wide.getOverviewTrend;
            const { tools: built } = registerAndCapture(createGscServiceStub(), {}, wide);

            const result = await built.get(AI_TOOL_NAMES.overview)!.handler({ period: '90d' }) as {
                seriesDetailTrimmed: boolean;
                trend: { series: Array<Record<string, unknown>> };
            };

            expect(result.seriesDetailTrimmed).toBe(true);
            expect(result.trend.series).toHaveLength(91);
            // The series SHAPE survives — only the nested dimensions go, and the
            // description points the model at the breakdown tool for them.
            expect(result.trend.series[0]).toEqual({ bucket: '2026-05-01', visitors: 0, pageviews: 0 });
            expect(result.trend.series.every(point => !('topPaths' in point))).toBe(true);
        });

        it('keeps per-bucket detail on windows inside the bucket budget', async () => {
            // The trim must not fire on the windows an operator reads most: at
            // 24h and 30d the series is well under the cap and the per-bucket
            // dimensions are the tool's whole value.
            const narrow = createTrafficServiceStub();
            narrow.getOverviewTrend = vi.fn(async () => ({
                current: { visitors: 10 },
                series: Array.from({ length: 31 }, (_, day) => ({
                    bucket: `2026-05-${String(day + 1).padStart(2, '0')}`,
                    visitors: day,
                    pageviews: day * 2,
                    topPaths: [{ path: '/markets', hits: 3 }],
                    topCountries: [],
                    topSources: []
                }))
            })) as typeof narrow.getOverviewTrend;
            const { tools: built } = registerAndCapture(createGscServiceStub(), {}, narrow);

            const result = await built.get(AI_TOOL_NAMES.overview)!.handler({ period: '30d' }) as {
                seriesDetailTrimmed: boolean;
                trend: { series: Array<Record<string, unknown>> };
            };

            expect(result.seriesDetailTrimmed).toBe(false);
            expect(result.trend.series[0]).toHaveProperty('topPaths');
        });

        it('advertises the custom range on every date-range tool description', async () => {
            // A capability the description omits is invisible to the model, which
            // reads descriptions rather than schemas when deciding how to call.
            for (const name of [
                AI_TOOL_NAMES.overview,
                AI_TOOL_NAMES.breakdown,
                AI_TOOL_NAMES.audience,
                AI_TOOL_NAMES.newVisitors,
                AI_TOOL_NAMES.redirects,
                AI_TOOL_NAMES.pageFlow
            ]) {
                expect(tools.get(name)!.description).toMatch(/startDate/);
            }
        });
    });

    describe('country filter', () => {
        let trafficStub: ReturnType<typeof createTrafficServiceStub>;
        let built: Map<string, IAiTool>;

        beforeEach(() => {
            trafficStub = createTrafficServiceStub();
            ({ tools: built } = registerAndCapture(createGscServiceStub(), {}, trafficStub));
        });

        it('passes a normalized country through to the breakdown read and echoes it', async () => {
            // The table stores uppercase codes, so a lowercase "kr" from the
            // model would otherwise match nothing and read as an empty country.
            const result = await built.get(AI_TOOL_NAMES.breakdown)!.handler({
                dimension: 'sources',
                country: 'kr'
            }) as { country: string | null };

            expect(trafficStub.getTrafficSources).toHaveBeenCalledWith(
                expect.objectContaining({ country: 'KR' }),
                true
            );
            expect(result.country).toBe('KR');
        });

        it('rejects a value that is not a two-letter country code', async () => {
            await expect(built.get(AI_TOOL_NAMES.breakdown)!.handler({ dimension: 'sources', country: 'Korea' }))
                .rejects.toThrow(/ISO-3166 alpha-2/);
            await expect(built.get(AI_TOOL_NAMES.newVisitors)!.handler({ country: 'K1' }))
                .rejects.toThrow(/ISO-3166 alpha-2/);
        });

        it('rejects the Cloudflare sentinels that ingestion never stores', async () => {
            // XX and T1 are well-formed but always collapse to NULL on ingest,
            // so a query for either could only ever report an empty country.
            await expect(built.get(AI_TOOL_NAMES.overview)!.handler({ country: 'xx' }))
                .rejects.toThrow(/non-country sentinel/);
            await expect(built.get(AI_TOOL_NAMES.breakdown)!.handler({ dimension: 'sources', country: 'T1' }))
                .rejects.toThrow(/non-country sentinel/);
        });

        it('refuses to combine a country with the geo dimension', async () => {
            // A geo breakdown filtered to one country only repeats the filter.
            await expect(built.get(AI_TOOL_NAMES.breakdown)!.handler({ dimension: 'geo', country: 'KR' }))
                .rejects.toThrow(/cannot be combined with dimension "geo"/);
        });

        it('scopes the new-visitor, audience, and overview reads', async () => {
            await built.get(AI_TOOL_NAMES.newVisitors)!.handler({ country: 'KR' });
            await built.get(AI_TOOL_NAMES.audience)!.handler({ country: 'KR' });
            await built.get(AI_TOOL_NAMES.overview)!.handler({ country: 'KR' });

            const scoped = expect.objectContaining({ country: 'KR' });
            expect(trafficStub.getNewVisitors).toHaveBeenCalledWith(scoped, 20, 0, true);
            expect(trafficStub.getDailyVisitors).toHaveBeenCalledWith(scoped, true);
            expect(trafficStub.getOverviewTrend).toHaveBeenCalledWith(scoped, true);
            expect(trafficStub.getEngagementMetrics).toHaveBeenCalledWith(scoped, true);
        });

        it('reports no live count beside country-scoped overview figures', async () => {
            // The live counter is never country-scoped, so pairing it with
            // Korean figures would present an all-country number as Korean.
            const result = await built.get(AI_TOOL_NAMES.overview)!.handler({ country: 'KR' }) as {
                liveVisitors: number | null;
            };

            expect(result.liveVisitors).toBeNull();
            expect(trafficStub.getLiveVisitorCount).not.toHaveBeenCalled();
        });

        it('leaves the reads unscoped when no country is given', async () => {
            const result = await built.get(AI_TOOL_NAMES.overview)!.handler({}) as {
                country: string | null; liveVisitors: number | null;
            };

            expect(result.country).toBeNull();
            expect(result.liveVisitors).toBe(3);
        });
    });

    describe('dashboard parity views', () => {
        it('serves the raw all-traffic aggregates the Crawlers tab shows, labeled as row counts', async () => {
            const paths = await tools.get(AI_TOOL_NAMES.crawlers)!.handler({ view: 'top-paths' }) as {
                measure: string; data: unknown;
            };
            const countries = await tools.get(AI_TOOL_NAMES.crawlers)!.handler({ view: 'top-countries' }) as {
                measure: string; data: unknown;
            };

            // The label is the guard against the reconciliation trap: these count
            // every event row, bot and human, with no ignore-list filter, and each
            // row is one group rather than a site-wide total — a different measure
            // from the visitor figures beside them, in neither direction.
            expect(paths.measure).toMatch(/not visitors/);
            expect(countries.measure).toMatch(/not visitors/);
            expect(paths.data).toEqual([{ key: '/markets', count: 41 }]);
            expect(countries.data).toEqual([{ key: 'US', count: 33 }]);
        });

        it('serves the keyword→page pairs panel with an explicit row cap', async () => {
            const gsc = createGscServiceStub();
            const { tools: built } = registerAndCapture(gsc);
            await built.get(AI_TOOL_NAMES.seo)!.handler({ view: 'keyword-pages', limit: 30 });

            const call = gsc.getKeywordPagePairs.mock.calls[0];
            expect(call).toBeDefined();
            const [, options] = call;
            // Omitting the limit returns every pair — right for the admin panel,
            // fatal for a context window.
            expect(options?.limit).toBe(30);
        });

        it('serves the redirect rule inventory, including rules that were never hit', async () => {
            // The analytics breakdown is hit-derived, so a zero-hit rule — the
            // retirement candidate the tool is meant to help identify — appears
            // only here.
            const result = await tools.get(AI_TOOL_NAMES.redirects)!.handler({ view: 'rules' }) as {
                total: number; enabled: number; scope: string; rules: Array<{ pattern: string }>;
            };

            expect(result.total).toBe(2);
            expect(result.enabled).toBe(1);
            expect(result.scope).toMatch(/not windowed/);
            expect(result.rules.map(rule => rule.pattern)).toEqual(['/old', '/retired']);
        });

        it('pages the rule inventory while still counting the whole of it', async () => {
            // The page caps what reaches the model's context window, not the DB
            // read — but `total` must keep counting rules the model has not been
            // shown, or a truncated page reads as the complete inventory.
            const redirects = tools.get(AI_TOOL_NAMES.redirects)!;
            const first = await redirects.handler({ view: 'rules', limit: 1 }) as {
                total: number; returned: number; hasMore: boolean; rules: Array<{ pattern: string }>;
            };
            const second = await redirects.handler({ view: 'rules', limit: 1, offset: 1 }) as {
                total: number; returned: number; hasMore: boolean; rules: Array<{ pattern: string }>;
            };

            expect(first.total).toBe(2);
            expect(first.returned).toBe(1);
            expect(first.hasMore).toBe(true);
            expect(first.rules.map(rule => rule.pattern)).toEqual(['/old']);

            expect(second.total).toBe(2);
            expect(second.hasMore).toBe(false);
            expect(second.rules.map(rule => rule.pattern)).toEqual(['/retired']);
        });

        it('defaults the redirect tool to analytics and rejects an unknown view', async () => {
            const result = await tools.get(AI_TOOL_NAMES.redirects)!.handler({}) as { view: string };
            expect(result.view).toBe('analytics');
            await expect(tools.get(AI_TOOL_NAMES.redirects)!.handler({ view: 'rewrite' }))
                .rejects.toThrow(/must be one of/);
        });

        it('reports site-wide account totals separately from the windowed funnel', async () => {
            // Seeding 'accounts' also activates the funnel's real acquisition
            // path, so the double must answer the directory lookup that path
            // makes per active account, not only the site-wide count.
            const { tools: built } = registerAndCapture(createGscServiceStub(), {
                accounts: {
                    countAccounts: vi.fn(async () => 240),
                    getAccount: vi.fn(async (id: string) => ({ id, createdAt: '2020-01-01T00:00:00.000Z' }))
                },
                wallets: { countDistinctOwners: vi.fn(async () => 60) }
            });

            const result = await built.get(AI_TOOL_NAMES.audience)!.handler({}) as {
                accounts: { scope: string; totalAccounts: number; walletAdoptionRate: number } | null;
            };

            expect(result.accounts).toMatchObject({ totalAccounts: 240, accountsWithWallets: 60 });
            expect(result.accounts!.walletAdoptionRate).toBeCloseTo(0.25);
            // Scope is carried on the payload, not just the description: these
            // totals sit beside windowed funnel figures and must never be
            // narrated as "accounts in the last 24 hours".
            expect(result.accounts!.scope).toMatch(/not windowed/);
        });

        it('reads accounts as null, never zero, when identity is unavailable', async () => {
            // Zero would be indistinguishable from a site with no accounts.
            const result = await tools.get(AI_TOOL_NAMES.audience)!.handler({}) as { accounts: unknown };
            expect(result.accounts).toBeNull();
        });

        it('reads the wallet adoption rate as null when the wallet store alone is absent', async () => {
            // Identity registers 'accounts' and 'wallets' separately, so one can
            // resolve without the other. A 0 rate here is a measured-looking claim
            // built from missing data — the model would narrate "0% of accounts
            // have connected a wallet" off nothing.
            const { tools: built } = registerAndCapture(createGscServiceStub(), {
                accounts: {
                    countAccounts: vi.fn(async () => 240),
                    getAccount: vi.fn(async (id: string) => ({ id, createdAt: '2020-01-01T00:00:00.000Z' }))
                }
            });

            const result = await built.get(AI_TOOL_NAMES.audience)!.handler({}) as {
                accounts: { totalAccounts: number; accountsWithWallets: number | null; walletAdoptionRate: number | null };
            };

            expect(result.accounts.totalAccounts).toBe(240);
            expect(result.accounts.accountsWithWallets).toBeNull();
            expect(result.accounts.walletAdoptionRate).toBeNull();
        });

        it('filters the registry to this provider only', () => {
            expect(listOwnAiTools(registry).map(tool => tool.name).sort())
                .toEqual(Object.values(AI_TOOL_NAMES).sort());
        });
    });

    describe('new-visitor projection', () => {
        it('strips the tid and subnet hash from every returned row', async () => {
            const result = await tools.get(AI_TOOL_NAMES.newVisitors)!.handler({}) as {
                visitors: Array<Record<string, unknown>>;
            };

            expect(result.visitors).toHaveLength(1);
            const [row] = result.visitors;
            expect(row).not.toHaveProperty('userId');
            expect(row).not.toHaveProperty('subnetHash');
            expect(JSON.stringify(result)).not.toContain('tid-abc123');
            expect(JSON.stringify(result)).not.toContain('deadbeefdeadbeef');
        });

        it('keeps the acquisition fields that make the row useful', async () => {
            const result = await tools.get(AI_TOOL_NAMES.newVisitors)!.handler({}) as {
                visitors: Array<Record<string, unknown>>;
            };

            expect(result.visitors[0]).toMatchObject({
                country: 'US',
                referrerDomain: 'google.com',
                landingPage: '/',
                device: 'desktop',
                pageViews: 2
            });
        });
    });

    describe('input validation', () => {
        it('rejects an unknown period rather than silently defaulting', async () => {
            await expect(tools.get(AI_TOOL_NAMES.overview)!.handler({ period: '99y' }))
                .rejects.toThrow(/must be one of/);
        });

        it('rejects an unknown breakdown dimension', async () => {
            await expect(tools.get(AI_TOOL_NAMES.breakdown)!.handler({ dimension: 'moon-phase' }))
                .rejects.toThrow(/dimension/);
        });

        it('rejects `source` paired with a dimension other than sources', async () => {
            await expect(tools.get(AI_TOOL_NAMES.breakdown)!.handler({ dimension: 'geo', source: 'google.com' }))
                .rejects.toThrow(/only valid with dimension "sources"/);
        });

        it('passes pathPrefix to the pages read and returns its section totals', async () => {
            const trafficStub = createTrafficServiceStub();
            const { tools: built } = registerAndCapture(undefined, {}, trafficStub);
            const result = await built.get(AI_TOOL_NAMES.breakdown)!.handler({
                dimension: 'pages',
                pathPrefix: '/zh',
                limit: 30
            }) as { pathPrefix: string; attribution: string; totals: { pageviews: number } };

            expect(trafficStub.getTopPages).toHaveBeenCalledWith(expect.anything(), 30, true, '/zh');
            expect(result.pathPrefix).toBe('/zh');
            expect(result.attribution).toBe('in-window');
            // The totals cover every matching path, so the model quotes them
            // instead of summing whichever buckets fit under the limit.
            expect(result.totals.pageviews).toBe(70);
        });

        it('returns null totals on dimensions other than pages', async () => {
            const result = await tools.get(AI_TOOL_NAMES.breakdown)!.handler({ dimension: 'geo' }) as { totals: unknown };
            expect(result.totals).toBeNull();
        });

        it('rejects pathPrefix on dimensions other than pages, and a prefix without a leading slash', async () => {
            const breakdown = tools.get(AI_TOOL_NAMES.breakdown)!;
            // Ignoring it would let the model narrate the whole site's landing
            // pages as if they were the section it asked about.
            await expect(breakdown.handler({ dimension: 'landing-pages', pathPrefix: '/zh' }))
                .rejects.toThrow(/only valid with dimension "pages"/);
            await expect(breakdown.handler({ dimension: 'pages', pathPrefix: 'zh' }))
                .rejects.toThrow(/must start with "\/"/);
        });

        it('rejects the crawler paths view without a valid botClass', async () => {
            await expect(tools.get(AI_TOOL_NAMES.crawlers)!.handler({ view: 'paths' }))
                .rejects.toThrow(/botClass/);
            await expect(tools.get(AI_TOOL_NAMES.crawlers)!.handler({ view: 'paths', botClass: 'human' }))
                .rejects.toThrow(/botClass/);
        });

        it('rejects an unknown SEO view', async () => {
            await expect(tools.get(AI_TOOL_NAMES.seo)!.handler({ view: 'backlinks' }))
                .rejects.toThrow(/view/);
        });

        it('clamps an oversized limit instead of honouring it', async () => {
            const result = await tools.get(AI_TOOL_NAMES.breakdown)!.handler({
                dimension: 'landing-pages',
                limit: 5000
            }) as { limit: number };

            expect(result.limit).toBeLessThanOrEqual(50);
        });

        it('defaults to excluding bots so counts match the dashboard', async () => {
            const result = await tools.get(AI_TOOL_NAMES.overview)!.handler({}) as { excludeBots: boolean };
            expect(result.excludeBots).toBe(true);
        });

        it('passes the keyword, window, and match mode to the keyword-history read', async () => {
            const gsc = createGscServiceStub();
            const { tools: built } = registerAndCapture(gsc);
            const seo = built.get(AI_TOOL_NAMES.seo)!;

            await seo.handler({ view: 'keyword-history', keyword: ' tronrelic ', period: '30d' });
            await seo.handler({ view: 'keyword-history', keyword: 'tron energy', match: 'contains', period: 'all', granularity: 'month' });

            expect(gsc.getKeywordHistory.mock.calls).toEqual([
                ['tronrelic', { kind: 'period', hours: 720 }, 'exact', undefined],
                ['tron energy', { kind: 'all' }, 'contains', 'month']
            ]);
        });

        it('rejects granularity on ranked views and unknown bucket sizes', async () => {
            // A bucket size on a ranked view would read as if it changed the answer.
            const seo = tools.get(AI_TOOL_NAMES.seo)!;
            await expect(seo.handler({ view: 'keywords', granularity: 'week' })).rejects.toThrow(/granularity/);
            await expect(seo.handler({ view: 'keywords-by-day', granularity: 'year' })).rejects.toThrow(/granularity/);
        });

        it('rejects keyword-history without a usable keyword or with an unknown match', async () => {
            const seo = tools.get(AI_TOOL_NAMES.seo)!;
            await expect(seo.handler({ view: 'keyword-history' })).rejects.toThrow(/keyword/);
            await expect(seo.handler({ view: 'keyword-history', keyword: '   ' })).rejects.toThrow(/keyword/);
            await expect(seo.handler({ view: 'keyword-history', keyword: 'x'.repeat(201) })).rejects.toThrow(/keyword/);
            await expect(seo.handler({ view: 'keyword-history', keyword: 'tron', match: 'fuzzy' })).rejects.toThrow(/match/);
        });

        it('rejects a keyword on views that would not filter by it', async () => {
            // Ignoring it would let a model narrate an unfiltered ranking as
            // if it were about that keyword. "pages" reads the page totals,
            // which hold no query at all.
            const seo = tools.get(AI_TOOL_NAMES.seo)!;
            await expect(seo.handler({ view: 'pages', keyword: 'tron' })).rejects.toThrow(/keyword-history/);
            await expect(seo.handler({ view: 'keywords-by-day', keyword: 'tron' })).rejects.toThrow(/keyword-history/);
            await expect(seo.handler({ view: 'keywords', match: 'contains' })).rejects.toThrow(/needs a "keyword"/);
        });

        it('passes sort, paging, and filters to the ranked reads and points at the next page', async () => {
            // The archive holds every query Google reported. A model that saw
            // one page without being told more exist would report it as the
            // whole list, which is how the 50-row cap hid most keywords.
            const gsc = createGscServiceStub();
            gsc.getKeywords.mockResolvedValueOnce({
                keywords: Array.from({ length: 50 }, (_unused, i) => ({ query: `q${i}`, clicks: 0 })),
                total: 120
            });
            const { tools: built } = registerAndCapture(gsc);

            const result = await built.get(AI_TOOL_NAMES.seo)!.handler({
                view: 'keywords',
                period: '90d',
                sort: 'impressions',
                limit: 50,
                offset: 50,
                minImpressions: 10,
                minPosition: 5,
                maxPosition: 20,
                pathPrefix: '/blog/'
            }) as Record<string, unknown>;

            expect(gsc.getKeywords.mock.calls[0][1]).toEqual({
                sort: 'impressions',
                limit: 50,
                offset: 50,
                minImpressions: 10,
                minPosition: 5,
                maxPosition: 20,
                pathPrefix: '/blog/'
            });
            expect(result).toMatchObject({
                sort: 'impressions',
                offset: 50,
                total: 120,
                returned: 50,
                hasMore: true,
                nextOffset: 100,
                filters: { minImpressions: 10, minPosition: 5, maxPosition: 20, pathPrefix: '/blog/' }
            });
            // The total is reported once, beside the paging fields.
            expect(result.data).not.toHaveProperty('total');
        });

        it('says when the last page has been read', async () => {
            const gsc = createGscServiceStub();
            const { tools: built } = registerAndCapture(gsc);

            const result = await built.get(AI_TOOL_NAMES.seo)!.handler({ view: 'pages' }) as Record<string, unknown>;

            expect(result).toMatchObject({ sort: 'clicks', offset: 0, total: 1, returned: 1, hasMore: false, nextOffset: null, filters: {} });
        });

        it('filters keyword-page pairs to one page given as a path or a full URL', async () => {
            // Rows report full URLs, so a model copies one back; both forms
            // must name the same page.
            const gsc = createGscServiceStub();
            const { tools: built } = registerAndCapture(gsc);
            const seo = built.get(AI_TOOL_NAMES.seo)!;

            await seo.handler({ view: 'keyword-pages', page: 'https://tronrelic.com/resource-markets?ref=x', keyword: 'Energy', match: 'contains' });
            await seo.handler({ view: 'keyword-pages', page: 'https://tronrelic.com' });
            await seo.handler({ view: 'keyword-pages', page: '/blog/post-one' });

            expect(gsc.getKeywordPagePairs.mock.calls.map(([, options]) => options)).toEqual([
                { sort: 'clicks', limit: 20, offset: 0, pagePath: '/resource-markets', keyword: 'Energy', match: 'contains' },
                { sort: 'clicks', limit: 20, offset: 0, pagePath: '/' },
                { sort: 'clicks', limit: 20, offset: 0, pagePath: '/blog/post-one' }
            ]);
        });

        it('rejects ranking arguments on views that do not rank rows', async () => {
            // A sort or filter on a series view would read as if it changed
            // the answer.
            const seo = tools.get(AI_TOOL_NAMES.seo)!;
            await expect(seo.handler({ view: 'keywords-by-day', sort: 'impressions' })).rejects.toThrow(/"sort" apply only/);
            await expect(seo.handler({ view: 'status', offset: 20 })).rejects.toThrow(/"offset" apply only/);
            await expect(seo.handler({ view: 'keyword-history', keyword: 'tron', page: '/' })).rejects.toThrow(/"page" apply only/);
        });

        it('rejects paging and filter values that could only mislead', async () => {
            const seo = tools.get(AI_TOOL_NAMES.seo)!;
            await expect(seo.handler({ view: 'keywords', sort: 'ctr' })).rejects.toThrow(/sort/);
            await expect(seo.handler({ view: 'keywords', offset: -1 })).rejects.toThrow(/offset/);
            await expect(seo.handler({ view: 'keywords', offset: 10001 })).rejects.toThrow(/offset/);
            await expect(seo.handler({ view: 'keywords', minImpressions: 0 })).rejects.toThrow(/minImpressions/);
            await expect(seo.handler({ view: 'keywords', minPosition: 0 })).rejects.toThrow(/minPosition/);
            await expect(seo.handler({ view: 'keywords', minPosition: 20, maxPosition: 5 })).rejects.toThrow(/greater than/);
            await expect(seo.handler({ view: 'pages', page: 'resource-markets' })).rejects.toThrow(/page/);
            await expect(seo.handler({ view: 'pages', page: '/', pathPrefix: '/blog/' })).rejects.toThrow(/not both/);
            await expect(seo.handler({ view: 'pages', pathPrefix: 'blog' })).rejects.toThrow(/pathPrefix/);
        });

        it('spreads the keyword-trend row budget across buckets instead of per bucket', async () => {
            // A 30-bucket window at the default limit would return 30 buckets x
            // 20 keywords without the spread — 600 rows against a 50-row ceiling.
            const gsc = createGscServiceStub();
            const { tools: built } = registerAndCapture(gsc);
            const result = await built.get(AI_TOOL_NAMES.seo)!.handler({ view: 'keywords-by-day', period: '30d' }) as {
                data: { buckets: Array<{ keywords: unknown[] }> };
            };

            const keywordRows = result.data.buckets.reduce((sum, bucket) => sum + bucket.keywords.length, 0);
            expect(result.data.buckets).toHaveLength(30);
            expect(keywordRows).toBeLessThanOrEqual(50);
            for (const bucket of result.data.buckets) {
                expect(bucket.keywords.length).toBeGreaterThanOrEqual(1);
            }
        });
    });

    describe('per-event tool', () => {
        let trafficStub: ReturnType<typeof createTrafficServiceStub>;
        let built: Map<string, IAiTool>;

        beforeEach(() => {
            trafficStub = createTrafficServiceStub();
            ({ tools: built } = registerAndCapture(createGscServiceStub(), {}, trafficStub));
        });

        it('is declared secret so MCP keeps it off the general mcp-users group', () => {
            // Every row carries the correlation keys the other traffic tools
            // strip. An under-declared sensitivity would pass the MCP safety
            // floor and reach every MCP user.
            const capability = built.get(AI_TOOL_NAMES.events)!.capability;
            expect(capability?.sensitivity).toBe('secret');
            expect(capability?.surfacesUntrustedContent).toBe(true);
        });

        it('defaults to the events view over 24 hours and labels the rows as raw', async () => {
            const result = await built.get(AI_TOOL_NAMES.events)!.handler({}) as {
                view: string; period: string; measure: string; order: string; offset: number;
            };

            expect(result.view).toBe('events');
            expect(result.period).toBe('24h');
            expect(result.order).toBe('newest');
            expect(result.offset).toBe(0);
            expect(result.measure).toMatch(/not visitors/);
        });

        it('passes validated filters through, normalizing the forms a model copies', async () => {
            await built.get(AI_TOOL_NAMES.events)!.handler({
                ipHash: 'E0D716BABF000000',
                asn: 'AS139341',
                tid: '550E8400-E29B-41D4-A716-446655440000',
                botClass: 'unclassified',
                pathPrefix: '/blog/',
                country: 'tr',
                order: 'oldest',
                limit: 5,
                offset: 10
            });

            const [range, filter, limit, offset, order] = trafficStub.listTrafficEvents.mock.calls[0]!;
            expect(range).toMatchObject({ country: 'TR' });
            expect(filter).toEqual({
                ipHash: 'e0d716babf000000',
                asn: 139341,
                tid: '550e8400-e29b-41d4-a716-446655440000',
                botClass: 'unclassified',
                pathPrefix: '/blog/'
            });
            expect(limit).toBe(5);
            expect(offset).toBe(10);
            expect(order).toBe('oldest');
        });

        it('groups sources by ip unless told otherwise', async () => {
            await built.get(AI_TOOL_NAMES.events)!.handler({ view: 'sources' });
            await built.get(AI_TOOL_NAMES.events)!.handler({ view: 'sources', groupBy: 'asn' });

            expect(trafficStub.getTrafficEventSources.mock.calls[0]![2]).toBe('ip');
            expect(trafficStub.getTrafficEventSources.mock.calls[1]![2]).toBe('asn');
        });

        it('rejects malformed filters instead of running a query that can only match nothing', async () => {
            const events = built.get(AI_TOOL_NAMES.events)!;
            await expect(events.handler({ ipHash: '203.0.113.7' })).rejects.toThrow(/16-character hex/);
            await expect(events.handler({ asn: 0 })).rejects.toThrow(/autonomous system number/);
            await expect(events.handler({ tid: 'not-a-uuid' })).rejects.toThrow(/UUID v4/);
            await expect(events.handler({ pathPrefix: 'blog' })).rejects.toThrow(/must start with "\/"/);
            await expect(events.handler({ botClass: 'robot' })).rejects.toThrow(/must be one of/);
            await expect(events.handler({ view: 'sources', groupBy: 'country' })).rejects.toThrow(/must be one of/);
            expect(trafficStub.listTrafficEvents).not.toHaveBeenCalled();
        });

        it('holds the window to 30 days, like the other raw-row reads', async () => {
            const events = built.get(AI_TOOL_NAMES.events)!;
            await expect(events.handler({ period: '90d' })).rejects.toThrow(/must be one of/);
            await expect(events.handler({
                startDate: '2026-08-01T00:00:00Z',
                endDate: '2026-10-01T00:00:00Z'
            })).rejects.toThrow(/at most 30 days/);
        });

        it('refuses to page past the offset ceiling', async () => {
            // Deep pages mean the filters are too loose, and each one is a longer
            // sorted read, so the model is told to narrow instead.
            await expect(built.get(AI_TOOL_NAMES.events)!.handler({ offset: 5001 }))
                .rejects.toThrow(/narrow the window or add filters/);
        });
    });

    describe('goal views', () => {
        const GOAL = 'resource-markets:outbound-click';

        it('lists every goal with dimension "goals"', async () => {
            const stub = createTrafficServiceStub();
            const built = registerAndCapture(undefined, {}, stub).tools;
            const result = await built.get(AI_TOOL_NAMES.breakdown)!.handler({ dimension: 'goals' }) as {
                buckets: unknown[]; attribution: string; goal: string | null;
            };
            expect(stub.getGoalSummary).toHaveBeenCalledTimes(1);
            expect(stub.getGoalSummary.mock.calls[0]![3]).toBeUndefined();
            expect(result.attribution).toBe('in-window');
            expect(result.goal).toBeNull();
        });

        it('narrows "goals" to one goal, and breaks it down by a property when asked', async () => {
            const stub = createTrafficServiceStub();
            const built = registerAndCapture(undefined, {}, stub).tools;
            await built.get(AI_TOOL_NAMES.breakdown)!.handler({ dimension: 'goals', goal: GOAL });
            expect(stub.getGoalSummary.mock.calls[0]![3]).toBe(GOAL);

            await built.get(AI_TOOL_NAMES.breakdown)!.handler({ dimension: 'goals', goal: GOAL, goalProperty: 'market' });
            expect(stub.getGoalPropertyBreakdown).toHaveBeenCalledTimes(1);
            expect(stub.getGoalPropertyBreakdown.mock.calls[0]![1]).toBe(GOAL);
            expect(stub.getGoalPropertyBreakdown.mock.calls[0]![2]).toBe('market');
        });

        it('attributes a goal to its session with dimensions "sources" and "landing-pages"', async () => {
            const stub = createTrafficServiceStub();
            const built = registerAndCapture(undefined, {}, stub).tools;
            const sources = await built.get(AI_TOOL_NAMES.breakdown)!.handler({ dimension: 'sources', goal: GOAL }) as {
                attribution: string;
            };
            await built.get(AI_TOOL_NAMES.breakdown)!.handler({ dimension: 'landing-pages', goal: GOAL });
            expect(stub.getGoalAttribution.mock.calls[0]![2]).toBe('source');
            expect(stub.getGoalAttribution.mock.calls[1]![2]).toBe('landing-page');
            // The plain session reads are not used for a goal question.
            expect(stub.getTrafficSources).not.toHaveBeenCalled();
            expect(sources.attribution).toMatch(/^session-of-goal/);
        });

        it('rejects goal arguments where they would be ignored', async () => {
            const breakdown = tools.get(AI_TOOL_NAMES.breakdown)!;
            await expect(breakdown.handler({ dimension: 'geo', goal: GOAL })).rejects.toThrow(/only valid with dimension/);
            await expect(breakdown.handler({ dimension: 'sources', goal: GOAL, goalProperty: 'market' }))
                .rejects.toThrow(/goalProperty/);
            await expect(breakdown.handler({ dimension: 'goals', goalProperty: 'market' })).rejects.toThrow(/goalProperty/);
            await expect(breakdown.handler({ dimension: 'sources', goal: GOAL, source: 'google.com' }))
                .rejects.toThrow(/cannot be combined/);
        });

        it('rejects a goal name or property key that could never have been recorded', async () => {
            const breakdown = tools.get(AI_TOOL_NAMES.breakdown)!;
            await expect(breakdown.handler({ dimension: 'goals', goal: 'outbound click' })).rejects.toThrow(/goal name/);
            await expect(breakdown.handler({ dimension: 'goals', goal: GOAL, goalProperty: '1market' }))
                .rejects.toThrow(/property key/);
        });

        it('lists goal rows with eventType "goal" and refuses them in the sources view', async () => {
            const stub = createTrafficServiceStub();
            const built = registerAndCapture(undefined, {}, stub).tools;
            const events = built.get(AI_TOOL_NAMES.events)!;
            const result = await events.handler({ eventType: 'goal', goal: GOAL }) as { measure: string; events: unknown[] };
            expect(stub.listGoalEvents).toHaveBeenCalledTimes(1);
            expect(stub.listTrafficEvents).not.toHaveBeenCalled();
            // The filter handed to the goal read carries no traffic_events event type.
            expect((stub.listGoalEvents.mock.calls[0]![1] as { eventType?: string }).eventType).toBeUndefined();
            expect(stub.listGoalEvents.mock.calls[0]![2]).toBe(GOAL);
            expect(result.measure).toMatch(/goal event rows/);

            await expect(events.handler({ view: 'sources', eventType: 'goal' })).rejects.toThrow(/only valid with view "events"/);
            await expect(events.handler({ eventType: 'page', goal: GOAL })).rejects.toThrow(/only valid with eventType "goal"/);
        });

        it('keeps the breakdown and per-event capabilities unchanged so MCP grants survive', () => {
            expect(tools.get(AI_TOOL_NAMES.breakdown)!.capability).toEqual({
                sideEffect: 'read', reversible: true, sensitivity: 'internal', surfacesUntrustedContent: true
            });
            expect(tools.get(AI_TOOL_NAMES.events)!.capability).toEqual({
                sideEffect: 'read', reversible: true, sensitivity: 'secret', surfacesUntrustedContent: true
            });
        });

        it('tells the model what goals are and how they are attributed', () => {
            const description = tools.get(AI_TOOL_NAMES.breakdown)!.description;
            expect(description).toMatch(/SESSION IT HAPPENED IN/);
            expect(description).toMatch(/unattributed/);
            expect(tools.get(AI_TOOL_NAMES.events)!.description).toMatch(/eventType "goal"/);
        });
    });

    describe('page flow tool', () => {
        it('normalizes the path and defaults to the entry scope', async () => {
            const stub = createTrafficServiceStub();
            const { tools: flowTools } = registerAndCapture(createGscServiceStub(), {}, stub);
            const result = await flowTools.get(AI_TOOL_NAMES.pageFlow)!.handler({
                path: 'https://tronrelic.com/resource-markets?utm_source=x#top'
            }) as { path: string; scope: string; clickhouseEnabled: boolean; excludeBots: boolean };

            expect(stub.getPageFlow).toHaveBeenCalledTimes(1);
            expect(stub.getPageFlow.mock.calls[0]![1]).toBe('/resource-markets');
            expect(stub.getPageFlow.mock.calls[0]![2]).toBe('entry');
            expect(result.path).toBe('/resource-markets');
            expect(result.scope).toBe('entry');
            expect(result.excludeBots).toBe(true);
            expect(result.clickhouseEnabled).toBe(true);
        });

        it('passes the any scope and caps the limit', async () => {
            const stub = createTrafficServiceStub();
            const { tools: flowTools } = registerAndCapture(createGscServiceStub(), {}, stub);
            await flowTools.get(AI_TOOL_NAMES.pageFlow)!.handler({ path: '/tools', scope: 'any', limit: 500 });

            expect(stub.getPageFlow.mock.calls[0]![2]).toBe('any');
            expect(stub.getPageFlow.mock.calls[0]![4]).toBe(50);
        });

        it('rejects a missing or relative path and an unknown scope', async () => {
            const flow = tools.get(AI_TOOL_NAMES.pageFlow)!;
            await expect(flow.handler({})).rejects.toThrow(/Parameter "path" is required/);
            await expect(flow.handler({ path: 'resource-markets' })).rejects.toThrow(/Parameter "path"/);
            await expect(flow.handler({ path: `/${'a'.repeat(600)}` })).rejects.toThrow(/Parameter "path"/);
            await expect(flow.handler({ path: '/', scope: 'exit' })).rejects.toThrow(/Parameter "scope" must be one of: entry, any/);
        });

        it('declares a read over untrusted paths, with path as the only required argument', () => {
            const flow = tools.get(AI_TOOL_NAMES.pageFlow)!;
            expect(flow.capability).toEqual({
                sideEffect: 'read', reversible: true, sensitivity: 'internal', surfacesUntrustedContent: true
            });
            expect(flow.inputSchema.required).toEqual(['path']);
        });
    });

    describe('conversion funnel composition', () => {
        it('returns the acquisition stage, not just the binary funnel', async () => {
            const result = await tools.get(AI_TOOL_NAMES.audience)!.handler({}) as {
                funnel: Record<string, unknown>;
            };

            // Identity is absent in this stub, so the stage is present-but-zero
            // rather than missing — the model must never infer signups from
            // `converted`, which counts returning account holders too.
            expect(result.funnel).toHaveProperty('newAccountVisitors');
            expect(result.funnel.newAccountVisitors).toBe(0);
            expect(result.funnel.converted).toBe(2);
        });
    });
});
