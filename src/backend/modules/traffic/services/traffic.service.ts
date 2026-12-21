/**
 * Traffic events service — sibling of UserService.
 *
 * Captures cookieless and pre-session HTTP traffic in ClickHouse so it does
 * not pollute the Mongo `users` collection.
 *
 * ## Why This Service Exists
 *
 * Bootstrap runs on a Next.js middleware → backend path rather than in the
 * browser, so no "client must run JavaScript" filter keeps bot traffic out and
 * every cookieless GET produces a row. That traffic is worth tracking, just not
 * in the identity collection. ClickHouse is the right tool for high-volume
 * append-only event data with rich dimensions.
 *
 * ## Design Decisions
 *
 * - **Singleton** matching `UserService` and `GscService` for consistent DI.
 *   `TrafficService` has no public `IXxxService` interface today; it is a
 *   user-module internal collaborator. If a plugin ever needs it, expose
 *   `ITrafficService` via the service registry as the user module already
 *   does for `UserService`.
 * - **Optional ClickHouse.** The `ClickHouseModule` skips initialization
 *   when `CLICKHOUSE_HOST` is unset. `TrafficService` mirrors that posture:
 *   when ClickHouse is unavailable every public method silently no-ops
 *   (writes drop, reads return `[]`). Mongo writes are gated independently,
 *   so losing the analytics is the only consequence of a missing CH host,
 *   not data corruption.
 * - **Async insert friendly.** `ClickHouseService` is configured with
 *   `wait_for_async_insert: 0`, so `recordEvent` returns once the row is
 *   buffered server-side. Errors surface via the async-insert error
 *   poller in `ClickHouseService` rather than the awaited promise. That
 *   matches what we want from a request-path call: never block the
 *   response on analytics persistence.
 */

import type { Request } from 'express';
import type {
    IAccountDirectoryService,
    IClickHouseService,
    IPageFlow,
    IPageFlowStep,
    ISystemLogService,
    ITrafficIgnoreSubject,
    PageFlowScope
} from '@/types';
import { REGION_HEADER, normalizeCountryCode, normalizeRegionCode } from '@/types';
import { getClientIP, getCountryFromIP, getDeviceCategory } from './geo.service.js';
import { getIpHash, getSubnetHash } from './ip-hash.js';
import { classifyTrafficRequest, isFromForgedReferrerPageLoad, type BotClass } from './bot-classifier.js';
import { applyBotRules, type IBotRuleMatcher } from './bot-rule-matcher.js';
import type { IFirstTouchSnapshot } from './first-touch-store.js';
import { classifyChannel, refererDomainFromUrl, type TrafficChannel } from './channel-classifier.js';
import { classifySourceApp, type SourceApp } from './source-app-classifier.js';
import { buildTrendBuckets, resolveTrendGranularity, trendBucketKey, trendBucketSql, type TrendGranularity } from './buildTrendBuckets.js';
import { UUID_V4_REGEX } from '../api/traffic-cookies.js';
import { SystemConfigService } from '../../../services/system-config/system-config.service.js';
import { env } from '../../../config/env.js';
import { formatClickHouseDateTime64Utc } from '../../../lib/formatClickHouseDateTime64Utc.js';
import { parseClickHouseDateTime64Utc } from '../../../lib/parseClickHouseDateTime64Utc.js';

/**
 * Categorical event types written to `traffic_events.event_type`.
 *
 * Kept as a string union (not an enum) so the wire format is the bare
 * string and matches the ClickHouse `LowCardinality(String)` column. New
 * event types can be added without changing the migration; the column
 * stays variable-cardinality.
 */
export type TrafficEventType = 'bootstrap' | 'session_start' | 'session_end' | 'page';

/**
 * Single row written to `traffic_events`.
 *
 * Field names match column names exactly so the service can pass the
 * object straight to `ClickHouseService.insert()` without a remap. Every
 * non-required field is `null`-able to keep the contract honest about
 * what middleware will and will not forward in Phase 1.
 */
export interface ITrafficEvent {
    /** `'bootstrap'` (cookie minted) or `'session_start'` (cookie-validated). */
    event_type: TrafficEventType;
    /** Server-side wall clock at write time. */
    timestamp: Date;
    /**
     * Analytics visitor key — the `tronrelic_tid` UUID, decoupled from
     * identity. A UUID v4 stored in the `candidate_uid` column; the field
     * name stays `candidate_uid` to avoid retyping a sort-key column.
     */
    candidate_uid: string;
    /**
     * Better Auth user id when the event was recorded for a logged-in
     * visitor, else `null`. Additive Phase-5 column (migration 012) that
     * attributes traffic to an account without re-keying `candidate_uid`.
     */
    user_id: string | null;
    /**
     * Referral code captured first-touch from an inbound `?ref=` (the
     * `tronrelic_ref` cookie), else `null`. Additive Phase-5 column.
     */
    referral_code: string | null;

    /**
     * Session duration in milliseconds. Populated only for `session_end`
     * events; `null` for every other event type. Drives the engagement
     * panel's average-duration metric. Additive column (migration 013).
     */
    duration_ms: number | null;

    /** Request URL or middleware-supplied `landingPath`. */
    path: string;
    /** HTTP `Referer` header, when present. */
    referer: string | null;
    /** `document.referrer` reported by the client (Phase 1 JSON body). */
    original_referrer: string | null;

    user_agent: string | null;
    accept_language: string | null;

    /** ISO-3166-1 alpha-2 derived from request IP at write time. */
    country: string | null;
    /** `'desktop' | 'mobile' | 'tablet' | 'bot' | 'unknown'`. */
    device: string;
    /**
     * Closed enum produced by `classifyUserAgent` at write time. `null`
     * is reserved for legacy rows written before the classifier landed
     * (Phases 0-4 of the traffic-events split) and for ClickHouse reads
     * that materialize those rows back through `getEventsForUser`.
     */
    bot_class: BotClass | null;

    utm_source: string | null;
    utm_medium: string | null;
    utm_campaign: string | null;
    utm_term: string | null;
    utm_content: string | null;

    sec_ch_ua: string | null;
    /** `0` or `1`. ClickHouse stores as `Nullable(UInt8)`. */
    sec_ch_ua_mobile: number | null;
    sec_ch_ua_platform: string | null;
    sec_fetch_dest: string | null;
    sec_fetch_mode: string | null;
    sec_fetch_site: string | null;

    /**
     * Cloudflare ray id (`CF-Ray` header) when the request traversed the
     * Cloudflare proxy, else `null`. A `null` here on production traffic
     * means the request hit the origin directly, bypassing Cloudflare —
     * the signal that distinguishes proxied scanners (a WAF-tuning
     * problem) from direct-to-origin scanners (a firewall problem).
     * Additive column (migration 014).
     */
    cf_ray: string | null;
    /**
     * Cloudflare's authoritative edge-derived country (`CF-IPCountry`
     * header, ISO-3166 alpha-2), else `null`. Kept alongside the local
     * GeoIP-derived `country` so the two sources can be compared.
     * Additive column (migration 014).
     */
    cf_ipcountry: string | null;

    /**
     * Keyed SHA-256 (16 hex chars) of the client IP, salted server-side —
     * see `services/ip-hash.ts`. Correlates events from the same client
     * without storing the address. Additive column (migration 015).
     */
    ip_hash: string | null;
    /**
     * Keyed SHA-256 (16 hex chars) of the client's containing network
     * (/24 IPv4, /48 IPv6). Groups address rotation within one provider
     * block — the signal that distinguishes one noisy source from a
     * distributed scanner fleet. Additive column (migration 015).
     */
    subnet_hash: string | null;

    /**
     * Acquisition channel classified at write time from the referrer, UTM
     * parameters, and paid click-IDs — see `services/channel-classifier.ts`.
     * Populated on `bootstrap` rows only: `page` rows carry the site's own
     * origin as referrer, so a per-row classification would be noise; they
     * store `null`, as do rows written before migration 016. Reads fall
     * back to classifying the referrer domain. Additive column (016).
     */
    channel: TrafficChannel | null;

    /**
     * Autonomous system number of the network the request came from, as
     * Cloudflare reported it in the {@link ASN_HEADER} header, else `null`.
     * Names the operator behind a source (a cloud provider, a carrier) that
     * the address hashes alone cannot, since the address is never stored.
     * Trusted only alongside `CF-Ray`, like `cf_ipcountry`. Additive column
     * (migration 019).
     */
    asn: number | null;

    /**
     * The social or messaging app whose in-app browser sent the request,
     * classified from the User-Agent at write time by
     * `services/source-app-classifier.ts`, else `null`. Those browsers send
     * no referrer, so this is what lets the source bucket credit such a
     * visit to the app instead of `direct`. Written on every row, because
     * the session-scoped source reads attribute from `page` rows. Rows
     * before migration 020 carry `null`. Additive column (migration 020).
     */
    source_app: SourceApp | null;

    /**
     * Id of the operator bot rule that matched the event, in `label` or
     * `monitor` mode, else `null`. Backs the per-rule match counts on the
     * Settings tab. Left out of the insert when `null` (see
     * {@link serializeTrafficEventForClickHouse}), so ingestion keeps working
     * before migration 021 adds the column. Additive column (migration 021).
     */
    bot_rule: string | null;

    /**
     * Cloudflare's first-level region as a full ISO 3166-2 code, such as
     * `US-TX` or `UA-43`, built from `cf_ipcountry` and the `REGION_HEADER`
     * value a zone Transform Rule sets, else `null`. Trusted only alongside
     * `CF-Ray`, like `cf_ipcountry`. Left out of the insert when `null`, so
     * ingestion keeps working before migration 026 adds the column.
     */
    cf_region: string | null;
}

/**
 * Request header carrying the client's autonomous system number.
 *
 * Cloudflare does not send the ASN by default, so a zone Transform Rule sets
 * this header to `to_string(ip.src.asnum)` on every request. The name cannot
 * start with `cf-` or `x-cf-`, because Cloudflare refuses rules that write
 * headers under its own prefixes. Exported so the README, the migration, and
 * the tests all refer to one spelling.
 */
export const ASN_HEADER = 'x-client-asn';

/**
 * Narrowing filters for the per-event diagnostic reads
 * ({@link TrafficService.listTrafficEvents} and
 * {@link TrafficService.getTrafficEventSources}).
 *
 * Every field is optional and they combine with AND. The caller validates
 * the values; the service binds each one as a query parameter, so none is
 * ever spliced into the SQL.
 */
export interface ITrafficEventFilter {
    /** Keep only `bootstrap` (first touch) or only `page` (beacon) rows. */
    eventType?: 'bootstrap' | 'page';
    /** Keep rows from one client, by its 16-hex-character `ip_hash`. */
    ipHash?: string;
    /** Keep rows from one /24 (IPv4) or /48 (IPv6) network, by `subnet_hash`. */
    subnetHash?: string;
    /** Keep rows from one autonomous system number. */
    asn?: number;
    /**
     * Keep rows of one bot class. `'unclassified'` matches rows whose
     * `bot_class` is NULL, the same folding the Crawlers tab uses.
     */
    botClass?: string;
    /** Keep rows from one browser, by its `tronrelic_tid` (`candidate_uid`). */
    tid?: string;
    /** Keep rows whose path starts with this prefix, such as `/blog/`. */
    pathPrefix?: string;
}

/**
 * One `traffic_events` row as the per-event read returns it.
 *
 * Reshaped from the stored row rather than passed through: the account id is
 * reduced to `loggedIn`, the raw `CF-Ray` value to `viaCloudflare`, and the
 * stored referrer URLs to a domain, so the read carries what a diagnosis
 * needs without the identifiers that would tie a row to a named account.
 */
export interface ITrafficEventListRow {
    /** ISO-8601 UTC time the event was recorded. */
    timestamp: string;
    /** `bootstrap` (server-recorded first touch) or `page` (client beacon). */
    eventType: string;
    /** The page path the event recorded. */
    path: string;
    /** The browser's `tronrelic_tid`, the key a Visitor is counted by. */
    tid: string;
    /** Whether the row carried a Better Auth account id. The id itself is not returned. */
    loggedIn: boolean;
    /** Stored country: Cloudflare's when present, else the local GeoIP lookup. */
    country: string | null;
    /** Cloudflare's country on its own, so a disagreement with `country` is visible. */
    cfIpCountry: string | null;
    /** Whether the request carried `CF-Ray`, meaning it reached the origin through Cloudflare. */
    viaCloudflare: boolean;
    /** Autonomous system number of the source network, or `null` when not recorded. */
    asn: number | null;
    /** Bot class from the classifier, or `null` on rows that predate it. */
    botClass: string | null;
    /** Device category derived from the User-Agent. */
    device: string;
    /**
     * The social or messaging app whose in-app browser sent the request,
     * derived from the User-Agent, or `null` for a plain browser, a bot, or
     * a row written before the column existed.
     */
    sourceApp: string | null;
    /** User-Agent, trimmed to 240 characters. Client-supplied text. */
    userAgent: string | null;
    /**
     * Domain the visitor arrived from. Read from `original_referrer` on
     * `page` rows, because their `referer` is the beacon's own page, and from
     * `referer` on every other row.
     */
    referrerDomain: string | null;
    /** Acquisition channel. Stored on `bootstrap` rows only, `null` elsewhere. */
    channel: string | null;
    /** Keyed hash of the client address. */
    ipHash: string | null;
    /** Keyed hash of the client's /24 or /48 network. */
    subnetHash: string | null;
}

/** A page of {@link ITrafficEventListRow} rows, newest or oldest first. */
export interface ITrafficEventListPage {
    rows: ITrafficEventListRow[];
    /** True when at least one more row matched beyond this page. */
    hasMore: boolean;
}

/**
 * The `candidate_uid` a goal is stored under when it has no tid: the visitor
 * had not allowed analytics, or their browser carried no `tronrelic_tid`
 * cookie. The column is a non-nullable `UUID` in the sort key, so the all-zero
 * UUID stands in for "none"; no minted tid can take this value.
 */
export const NO_TID = '00000000-0000-0000-0000-000000000000';

/**
 * Single row written to `traffic_goal_events` (migration 024).
 *
 * Field names match the column names so the row passes straight to
 * `ClickHouseService.insert()`. The request-derived fields are built by the
 * same `buildTrafficEvent` the page beacon uses, so a goal's bot class,
 * country, device, network, and address hashes mean exactly what they mean on
 * a `page` row.
 */
export interface ITrafficGoalEvent {
    /** Server wall clock when the goal was recorded. */
    timestamp: Date;
    /** The visitor's `tronrelic_tid`, or {@link NO_TID} when there is none. */
    candidate_uid: string;
    /** Better Auth user id when logged in with analytics consent, else `null`. */
    user_id: string | null;
    /** The validated `<owner>:<action>` goal name. */
    goal: string;
    /** The owner's properties, validated and copied. */
    properties: Record<string, string>;
    /**
     * Path of the page the goal happened on, read from the request's
     * same-site `Referer`, or `''` when that cannot be determined.
     */
    path: string;
    /** 1 when the visitor allowed analytics; 0 for an anonymous goal. */
    analytics_consent: 0 | 1;
    /** Bot class from the classifier and the operator's bot rules. */
    bot_class: BotClass | null;
    /** Id of the bot rule that matched, else `null`. */
    bot_rule: string | null;
    /** Stored country: Cloudflare's when attested, else the local GeoIP lookup. */
    country: string | null;
    /** Cloudflare's full region code when attested, else `null`; omitted from the insert when `null`. */
    cf_region: string | null;
    /** Device category derived from the User-Agent. */
    device: string;
    /** Autonomous system number of the source network, else `null`. */
    asn: number | null;
    /** Keyed hash of the client address; `null` for an anonymous goal. */
    ip_hash: string | null;
    /** Keyed hash of the client's network; `null` for an anonymous goal. */
    subnet_hash: string | null;
}

/** One goal's totals over a window, as {@link TrafficService.getGoalSummary} returns it. */
export interface ITrafficGoalSummaryRow {
    /** The goal name, such as `resource-markets:outbound-click`. */
    goal: string;
    /** Every goal event in the window, including anonymous ones. */
    events: number;
    /**
     * Distinct visitors who reached the goal: tids that recorded the goal and
     * meet the Visitor rule (a `page` event in the same window).
     */
    visitors: number;
    /** Events with no tid, from visitors without analytics consent or without a cookie. */
    unattributedEvents: number;
    /** Property keys seen on this goal in the window, sorted, for choosing a breakdown. */
    propertyKeys: string[];
}

/** One value of one goal property, as {@link TrafficService.getGoalPropertyBreakdown} returns it. */
export interface ITrafficGoalPropertyBucket {
    /** The property's value, or `null` for events that did not set it. */
    value: string | null;
    /** Goal events carrying this value. */
    events: number;
    /** Distinct visitors among them, by the Visitor rule. */
    visitors: number;
}

/** One time bucket of a goal's trend, as {@link TrafficService.getGoalTrend} returns it. */
export interface ITrafficGoalTrendPoint {
    /** Bucket start: ISO-8601 UTC for hour buckets, `YYYY-MM-DD` for day buckets. */
    bucket: string;
    /** Goal events in the bucket, anonymous ones included. */
    events: number;
    /**
     * Distinct visitors who reached the goal in the bucket, by the Visitor
     * rule. Not additive across buckets: a visitor who reached the goal in
     * three hours counts once in each.
     */
    visitors: number;
}

/** One goal over time, bucketed by hour or day and zero-filled across the window. */
export interface ITrafficGoalTrend {
    /** Bucket size: hourly for windows of 48 hours or less, daily otherwise. */
    granularity: TrendGranularity;
    /** One point per bucket in the window, oldest first. */
    series: ITrafficGoalTrendPoint[];
}

/** Which session attribute {@link TrafficService.getGoalAttribution} groups by. */
export type TrafficGoalAttributionDimension = 'source' | 'landing-page';

/**
 * Why a goal event landed in its attribution bucket.
 *
 * - `session` — credited to the session it happened in.
 * - `unattributed` — no tid, so there is no session to look up.
 * - `no-session` — has a tid, but no `page` session of that tid was running
 *   when the goal fired (for example a client that never sent page beacons).
 * - `resumed-session` — the session it happened in was a tab resumed after
 *   the 30-minute gap, which the source and landing-page panels exclude
 *   because nobody arrived from anywhere.
 */
export type TrafficGoalAttributionKind = 'session' | 'unattributed' | 'no-session' | 'resumed-session';

/** Bucket label for each kind of goal event that has no session source or landing page. */
export const GOAL_ATTRIBUTION_LABELS: Readonly<Record<Exclude<TrafficGoalAttributionKind, 'session'>, string>> = {
    'unattributed': '(unattributed)',
    'no-session': '(no session)',
    'resumed-session': '(resumed session)'
};

/** One attribution bucket, as {@link TrafficService.getGoalAttribution} returns it. */
export interface ITrafficGoalAttributionBucket {
    /**
     * The session's source or landing path for a `session` bucket, otherwise
     * the {@link GOAL_ATTRIBUTION_LABELS} label for its kind.
     */
    key: string;
    /** Why the events landed here. */
    kind: TrafficGoalAttributionKind;
    /** Goal events in the bucket. */
    events: number;
    /** Distinct visitors among them, by the Visitor rule. */
    visitors: number;
    /** Distinct sessions the goal happened in; 0 outside `session` buckets. */
    sessions: number;
    /** Acquisition channel of a source bucket, else `null`. */
    channel: TrafficChannel | null;
}

/** One `traffic_goal_events` row as the per-event read returns it. */
export interface ITrafficGoalEventListRow {
    /** ISO-8601 UTC time the goal was recorded. */
    timestamp: string;
    /** The goal name. */
    goal: string;
    /** The owner's properties, as written. */
    properties: Record<string, string>;
    /** The browser's tid, or `null` for an anonymous goal. */
    tid: string | null;
    /** Whether the row carried an account id. The id itself is not returned. */
    loggedIn: boolean;
    /** Whether the visitor allowed analytics. */
    analyticsConsent: boolean;
    /** Stored country. */
    country: string | null;
    /** Device category. */
    device: string;
    /** Bot class, or `null` when none was recorded. */
    botClass: string | null;
    /** Autonomous system number, or `null` when not recorded. */
    asn: number | null;
    /** The page the goal happened on, or `''` when unknown. */
    path: string;
    /** Keyed hash of the client address, `null` for an anonymous goal. */
    ipHash: string | null;
    /** Keyed hash of the client's network, `null` for an anonymous goal. */
    subnetHash: string | null;
}

/** A page of {@link ITrafficGoalEventListRow} rows. */
export interface ITrafficGoalEventListPage {
    rows: ITrafficGoalEventListRow[];
    /** True when at least one more row matched beyond this page. */
    hasMore: boolean;
}

/** Which column {@link TrafficService.getTrafficEventSources} groups events by. */
export type TrafficSourceKey = 'ip' | 'subnet' | 'asn';

/**
 * One source's activity over a window, as
 * {@link TrafficService.getTrafficEventSources} returns it.
 *
 * Shaped to answer "is this one machine, one network, or one operator, and
 * what did it do" in a single row: the counts show volume and spread, and the
 * sampled arrays show where it claimed to be and how it was classified.
 */
export interface ITrafficEventSource {
    /** The grouped value: an `ip_hash`, a `subnet_hash`, or an ASN as a decimal string. */
    key: string;
    /** Every event row from the source. */
    events: number;
    /** Of those, `page` rows, meaning a client that ran JavaScript. */
    pageEvents: number;
    /** Distinct `tronrelic_tid` values, meaning distinct browsers. */
    distinctTids: number;
    /** Distinct `ip_hash` values inside the source. */
    distinctIps: number;
    /** Distinct `subnet_hash` values inside the source. */
    distinctSubnets: number;
    /** Distinct paths requested. */
    distinctPaths: number;
    /** ISO-8601 UTC time of the first event in the window. */
    firstSeen: string;
    /** ISO-8601 UTC time of the last event in the window. */
    lastSeen: string;
    /** Up to five distinct stored countries. */
    countries: string[];
    /** Up to five distinct ASNs. */
    asns: number[];
    /** Up to five distinct bot classes, with NULL shown as `unclassified`. */
    botClasses: string[];
    /** The most frequent User-Agent, trimmed to 240 characters, or `null`. */
    topUserAgent: string | null;
}

/**
 * Column each {@link TrafficSourceKey} groups on. A fixed map rather than
 * caller input, because a column name cannot be a bound parameter and so is
 * the one part of these queries that is interpolated.
 */
const SOURCE_KEY_COLUMNS: Readonly<Record<TrafficSourceKey, string>> = {
    ip: 'ip_hash',
    subnet: 'subnet_hash',
    asn: 'asn'
};

/**
 * Options for `getEventsForUser`.
 */
export interface IGetEventsForUserOptions {
    /** Maximum rows to return. Default: 50 — Phase 3 only needs the earliest few. */
    limit?: number;
    /** Earliest event types to include. Default: all. */
    eventTypes?: TrafficEventType[];
}

/**
 * One bucket of an aggregate read. The `key` is the dimension value
 * (bot_class, country, path, user_agent), `count` is the row count.
 *
 * `key` is `string | null` because ClickHouse `Nullable(...)` columns
 * legitimately carry `null` for "not classified yet" / "not derivable
 * from request" — the dashboard distinguishes those from low-cardinality
 * known values, so the wire shape preserves the difference rather than
 * coercing to an empty string.
 */
export interface ITrafficAggregateBucket {
    key: string | null;
    count: number;
}

/**
 * Common params shared by every aggregate read. `sinceHours` defaults to
 * 24 because the Phase 5 admin dashboard tracks "what happened today" by
 * default; longer windows are explicitly chosen by the operator.
 */
export interface ITrafficAggregateOptions {
    /** Lookback window in hours. Clamped to `[1, 720]` (30 days) by the controller. */
    sinceHours?: number;
    /** Max rows for top-N reads. Clamped to `[1, 200]` by the controller. */
    limit?: number;
}

/**
 * Inclusive date window for the dashboard analytics reads, optionally narrowed
 * to one country.
 *
 * Defined locally (rather than imported from the user module) so the traffic
 * module owns its analytics surface and does not couple to the soon-to-be-
 * removed `UserService`.
 */
export interface IAnalyticsDateRange {
    /** Start of the window (inclusive). */
    since: Date;
    /** End of the window (inclusive). Defaults to "now" when omitted. */
    until?: Date;
    /**
     * Restrict the read to event rows recorded from this ISO-3166 alpha-2
     * country (e.g. `'KR'`). Applied per row, so a visitor whose rows span two
     * countries counts in each. Omit for every country.
     */
    country?: string;
}

/** One day's distinct-visitor count. */
export interface IDailyVisitorPoint {
    day: string;
    visitors: number;
}

/**
 * One day's per-bot-class row counts. `counts` is keyed by the `BotClass`
 * value (`human`, `search_engine`, `ai_crawler`, ...), with rows whose
 * `bot_class` is NULL folded into an `'unclassified'` bucket so pre-classifier
 * data stays visible on the trend chart.
 */
export interface IBotClassDailyPoint {
    /** Calendar day in `YYYY-MM-DD`. */
    day: string;
    /** Row count per bot class for the day. */
    counts: Record<string, number>;
}

/**
 * Referrer-domain (or `'direct'`) bucket. `visitors` (distinct tids) is the
 * primary measure — the convention every analytics platform leads with —
 * while `count` keeps the raw event rows for diagnostic context.
 */
export interface ITrafficSourceBucket {
    source: string;
    /** Distinct visitors (tids) — the primary measure. */
    visitors: number;
    /** Raw event rows. */
    count: number;
    /**
     * Acquisition channel for the bucket — the most frequent stored
     * write-time value among the bucket's rows, else classified server-side
     * from the referrer domain when no row carries one (pre-migration-016
     * data). A mixed bucket (google.com serving both organic and cpc) badges
     * with its dominant channel.
     */
    channel: TrafficChannel;
}

/** Landing-path bucket: distinct visitors primary, raw event rows secondary. */
export interface ILandingPageBucket {
    path: string;
    /** Distinct visitors (tids) — the primary measure. */
    visitors: number;
    /** Raw event rows. */
    count: number;
}

/**
 * Every-pageview breakdown by path: the rows the caller asked for plus totals
 * over every path that matched, so a prefix such as `/zh` can be reported as
 * one figure even when it spans more paths than the row cap returns.
 */
export interface IPageViewBreakdown {
    /** Paths by visitors descending, capped at the caller's limit. `count` is pageviews. */
    buckets: ILandingPageBucket[];
    /** Totals over every matching path, not only the returned rows. */
    totals: {
        /** Distinct visitors (tids) who viewed at least one matching path. */
        visitors: number;
        /** Pageviews across every matching path. */
        pageviews: number;
        /** How many distinct paths matched. */
        paths: number;
    };
}

/** Country (ISO-3166 alpha-2) bucket. `null` excluded by the query. */
export interface IGeoBucket {
    country: string | null;
    /** Distinct visitors (tids) — the primary measure. */
    visitors: number;
    /** Raw event rows. */
    count: number;
}

/** Device-category bucket. */
export interface IDeviceBucket {
    device: string;
    /** Distinct visitors (tids) — the primary measure. */
    visitors: number;
    /** Raw event rows. */
    count: number;
}

/** New-vs-returning split for one day, keyed off each tid's global first-seen. */
export interface IRetentionPoint {
    day: string;
    newVisitors: number;
    returningVisitors: number;
}

/**
 * Binary conversion funnel: distinct visitors (tids) vs. tids that ever carried
 * a non-null `user_id` (i.e. were logged in for at least one event).
 *
 * `converted` counts *any* logged-in visitor — including long-standing account
 * holders returning — so it measures login attribution, not acquisition. The
 * acquisition stage is composed by the controller from this funnel plus the
 * identity module's account-creation dates — see {@link IConversionFunnelResponse}.
 */
export interface IBinaryConversionFunnel {
    distinctVisitors: number;
    converted: number;
    conversionRate: number;
}

/**
 * Wire shape of `GET /analytics/conversion-funnel`: the ClickHouse funnel plus
 * the acquisition stage the controller composes against Better Auth account
 * `createdAt` — the creation-date ground truth, immune to both re-login noise
 * and the traffic table's 18-month TTL (a first-*event* proxy would re-mint
 * long-standing accounts as "new" once their earliest rows expire).
 */
export interface IConversionFunnelResponse extends IBinaryConversionFunnel {
    /**
     * Distinct in-window visitors (tids) attributed to accounts *created*
     * during the window. Counted in visitor units so the funnel stages nest
     * (always a subset of `converted`); an account created outside traffic
     * tracking contributes no tids and is not counted.
     */
    newAccountVisitors: number;
}

/**
 * Max concurrent directory reads when resolving the funnel's active accounts.
 *
 * The active set is uncapped (a custom analytics range is not window-bounded)
 * and the directory exposes no bulk created-between query, so the per-id
 * fan-out is chunked to keep concurrent Mongo reads bounded rather than
 * starving the pool on a large window.
 */
export const ACCOUNT_LOOKUP_BATCH_SIZE = 25;

/**
 * Compose the full three-stage conversion funnel: the ClickHouse binary funnel
 * plus the acquisition stage resolved against Better Auth account-creation
 * dates.
 *
 * Extracted so the REST controller and the AI tool return the *same* funnel.
 * The acquisition stage crosses two stores on purpose — ClickHouse knows which
 * accounts appeared logged-in during the window, but only the identity module
 * knows when an account was created, which is the ground truth a first-login
 * proxy cannot match (re-logins after the traffic table's TTL expiry would
 * otherwise re-mint long-standing accounts as "new").
 *
 * @param trafficService - Source of the binary funnel and the tid counts.
 * @param accounts - Identity's account directory, or undefined when identity is
 *                   unavailable; the stage then reads 0 rather than failing the
 *                   whole funnel, since a missing acquisition number is better
 *                   than no funnel at all.
 * @param range - The analytics window, whose bounds also define "created during".
 * @param excludeBots - Whether to restrict counts to human-classified rows.
 * @returns The funnel with `newAccountVisitors` populated.
 */
export async function composeConversionFunnel(
    trafficService: TrafficService,
    accounts: IAccountDirectoryService | undefined,
    range: IAnalyticsDateRange,
    excludeBots: boolean
): Promise<IConversionFunnelResponse> {
    const funnel = await trafficService.getBinaryConversionFunnel(range, excludeBots);
    const response: IConversionFunnelResponse = { ...funnel, newAccountVisitors: 0 };

    if (accounts && funnel.converted > 0) {
        const activeIds = await trafficService.getActiveAccountIds(range, excludeBots);
        const until = range.until ?? new Date();

        const summaries: Awaited<ReturnType<typeof accounts.getAccount>>[] = [];
        for (let i = 0; i < activeIds.length; i += ACCOUNT_LOOKUP_BATCH_SIZE) {
            const batch = activeIds.slice(i, i + ACCOUNT_LOOKUP_BATCH_SIZE);
            summaries.push(...await Promise.all(batch.map(id => accounts.getAccount(id))));
        }

        const newAccountIds = summaries
            .filter((account): account is NonNullable<typeof account> => account !== null)
            .filter(account => account.createdAt >= range.since && account.createdAt <= until)
            .map(account => account.id);

        response.newAccountVisitors = await trafficService.countTidsForUsers(range, newAccountIds, excludeBots);
    }

    return response;
}

/** UTM-campaign aggregate joined to the binary conversion. */
export interface ICampaignPerformanceBucket {
    campaign: string;
    source: string;
    medium: string;
    visitors: number;
    conversions: number;
    conversionRate: number;
}

/**
 * Engagement metrics computed from `session_end` and `page` events. Reads near
 * zero until Phase D wires the session-event emission surface.
 */
export interface IEngagementMetrics {
    sessions: number;
    avgDurationMs: number;
    pagesPerSession: number;
    bounceRate: number;
}

/**
 * Headline KPIs for one window of the overview trend. `sessions`,
 * `avgDurationMs`, and `bounceRate` read zero until session-event emission
 * ships (Phase D) — consumers should treat `sessions === 0` as
 * "instrumentation not available", not as a measured zero.
 */
export interface IOverviewKpis {
    /**
     * Distinct Unique Visitors — tids that emitted a `page` event (ran JS) in
     * the window, per the request's bot filter. Cookieless bots never run JS,
     * so this excludes them by construction, not by classification. See the
     * canonical-visitor note by {@link SESSION_GAP_SECONDS}.
     */
    visitors: number;
    /**
     * Visitors (page-event tids) whose page rows are human-classified or
     * unclassified. With bots excluded this equals `visitors`; with bots
     * included it separates real people from JS-running bots that slipped past
     * the classifier. Non-JS bots are already absent from both sides.
     */
    humanVisitors: number;
    /**
     * Visitors (page-event tids) whose page rows are bot-classified — a
     * JavaScript-running bot (headless scraper) the classifier caught. 0 when
     * the request excludes bots. Cookieless non-JS bots never reach this count.
     */
    botVisitors: number;
    /** Interactive `page` events in the window. */
    pageviews: number;
    /** Derived sessions attributed to the window by their start. */
    sessions: number;
    /** Average derived-session duration in ms. */
    avgDurationMs: number;
    /** Bounced sessions / sessions (0-1). */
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
    /** Bucket start — ISO-8601 UTC for hour buckets, `YYYY-MM-DD` for days. */
    bucket: string;
    /** Distinct visitors (tids) in the bucket. */
    visitors: number;
    /** Interactive `page` events in the bucket. */
    pageviews: number;
    /**
     * The bucket's most-hit paths (top 3 by `page`-event count, descending) so
     * the chart tooltip can answer "what did they hit?" without a drill-down
     * request. Empty for zero-traffic buckets. Page-hit counts, not distinct
     * visitors — a path is the URL a `page` beacon reported.
     */
    topPaths: IOverviewTrendPath[];
    /**
     * The bucket's most-active countries (top 3 by distinct visitors,
     * descending). Measured in DISTINCT VISITORS, not page views — a country is
     * a property of the visitor, so a single person refreshing must not inflate
     * it. Shares the visitor unit with the Unique-Visitors bar and the Geo panel;
     * intentionally does not sum to the bucket's total visitors (a bucket can
     * span several countries). Empty for zero-traffic buckets.
     */
    topCountries: IOverviewTrendCountry[];
    /**
     * The bucket's top acquisition sources (top 3 by distinct visitors,
     * descending). Measured in DISTINCT VISITORS by each visitor's first-touch
     * origin — "where did this bucket's visitors come from?", matching
     * {@link topCountries} and the visitor bar rather than {@link topPaths}'
     * page-view unit. Source can only come from the first-touch `bootstrap` row
     * (a `page` row's referrer is the site's own domain), so this is a join, not
     * a plain group-by. Empty for zero-traffic buckets.
     */
    topSources: IOverviewTrendSource[];
}

/**
 * The unified dashboard headline: current-window KPIs, the equal-length
 * previous window for delta rendering, and the zero-filled time series.
 */
export interface IOverviewTrend {
    /** Bucket size — hourly for windows ≤ 48h, daily otherwise. */
    granularity: 'hour' | 'day';
    /** KPIs for the requested window. */
    current: IOverviewKpis;
    /** KPIs for the equal-length window immediately before it. */
    previous: IOverviewKpis;
    /** Zero-filled per-bucket visitors/pageviews, oldest first. */
    series: IOverviewTrendPoint[];
}

/**
 * Resolved inputs for one served-redirect row, built by the redirects
 * controller from the edge-middleware beacon and handed to
 * {@link TrafficService.recordRedirectHit}. Kept as pre-resolved data (not the
 * Express request) so the service stays a thin ClickHouse writer — the
 * controller owns request parsing, bot classification, and header extraction.
 */
export interface IRedirectHitInput {
    /** The matched rule's source pattern — the analytics grouping key. */
    pattern: string;
    /** The actual requested path (reveals which sub-paths hit a prefix rule). */
    path: string;
    /** The rule's destination at hit time. */
    destination: string;
    /** True for a 301 (permanent), false for a 302 (temporary). */
    permanent: boolean;
    /** Classification of the requesting client, powering the humans-only filter. */
    botClass: BotClass;
    /** Cloudflare edge country (ISO-3166 alpha-2), or null when unknown. */
    country: string | null;
}

/** One time bucket of the redirect-hit trend series. */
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
    /** The rule's most-recent destination in the window (rules can be retargeted). */
    destination: string;
    /** Whether the most-recent hit was a 301 (permanent) rather than a 302. */
    permanent: boolean;
    /** Redirects served for this pattern in the window (honors the humans-only filter). */
    hits: number;
}

/**
 * Windowed redirect analytics for the `/system/traffic` Redirects tab: a
 * headline total with a human/bot split, a zero-filled hits-over-time series
 * (hourly for windows ≤ 48h, daily otherwise), and a per-pattern breakdown so
 * operators see which legacy URLs still earn their redirect.
 */
export interface IRedirectAnalytics {
    /** Bucket size — hourly for windows ≤ 48h, daily otherwise. */
    granularity: 'hour' | 'day';
    /** Redirects served in the window (humans-only when `excludeBots`). */
    total: number;
    /** Human-classified redirects in the window (always unfiltered, for the split badge). */
    humanTotal: number;
    /** Bot-classified redirects in the window (always unfiltered, for the split badge). */
    botTotal: number;
    /** Zero-filled per-bucket hit counts, oldest first. */
    series: IRedirectTrendPoint[];
    /** Per-pattern hit totals, most-hit first. */
    byPattern: IRedirectPatternStat[];
}

/**
 * One row of the analytics new-arrivals table: a tid whose global first-seen
 * (across the full table) falls inside the window, with its first-touch
 * attribution, lifetime page-view count (`page` events only — bootstrap
 * first touches are not views), and in-window derived-session count.
 * Shaped to the frontend `IVisitorOrigin` the `/system/traffic` panel renders
 * directly. `searchKeyword` is always null — `traffic_events` carries no
 * keyword column.
 */
export interface INewVisitorOrigin {
    userId: string;
    firstSeen: string;
    lastSeen: string;
    country: string | null;
    referrerDomain: string | null;
    landingPage: string | null;
    device: string;
    utm: { source: string | null; medium: string | null; campaign: string | null; term: string | null; content: string | null } | null;
    searchKeyword: string | null;
    sessionsCount: number;
    pageViews: number;
    /**
     * First-touch salted subnet hash (16 hex chars, migration 015) — the
     * "same source?" correlation key. Identical values across rows mean the
     * same /24 (IPv4) or /48 (IPv6); `null` for rows written before the
     * column existed.
     */
    subnetHash: string | null;
}

/** A page of {@link INewVisitorOrigin} rows plus the unpaginated total. */
export interface INewVisitorsPage {
    visitors: INewVisitorOrigin[];
    total: number;
}

/**
 * One high-volume source network surfaced by {@link TrafficService.getHighVolumeSubnets}.
 * `subnetHash` is the same salted /24 (IPv4) or /48 (IPv6) hash the New Visitors
 * "Source" column shows, so the dashboard can flag matching rows. An annotation,
 * never an exclusion — see {@link HIGH_VOLUME_SUBNET_MIN_REQUESTS}. `visitors`
 * counts every tid from the network; `pageVisitors` the subset that ran JS
 * (emitted a page event) — a network whose `visitors` far exceeds its
 * `pageVisitors` is the cookieless-bot signature.
 */
export interface IHighVolumeSubnet {
    /** Salted subnet hash (16 hex chars) — matches {@link INewVisitorOrigin.subnetHash}. */
    subnetHash: string;
    /** Total events from the network in the window. */
    requests: number;
    /** Distinct tids (candidate_uids) from the network in the window. */
    visitors: number;
    /** Distinct tids that emitted a `page` event (ran JS) — the human-leaning subset. */
    pageVisitors: number;
}

/**
 * Drill-down breakdown for a single referrer source. Shaped to the frontend
 * `ITrafficSourceDetails`. Percentages are each dimension's share of the
 * source's total pageviews. `searchKeywords` is always empty (no keyword
 * column) and `walletsConnected` / `walletsVerified` are always zero
 * (`traffic_events` has no wallet column — conversion is the binary
 * "ever logged in" proxy via `user_id`).
 */
export interface ITrafficSourceDetailsResult {
    source: string;
    visitors: number;
    landingPages: Array<{ path: string; count: number; percentage: number }>;
    countries: Array<{ country: string; count: number; percentage: number }>;
    devices: Array<{ device: string; count: number; percentage: number }>;
    utmCampaigns: Array<{ source: string; medium: string; campaign: string; count: number }>;
    searchKeywords: Array<{ keyword: string; count: number }>;
    engagement: { avgSessions: number; avgPageViews: number; avgDuration: number };
    conversion: { walletsConnected: number; walletsVerified: number; conversionRate: number };
}

/**
 * One row of the unified Visitors table: a single tid carrying both halves of
 * what the dashboard needs to explain a visitor — first-touch acquisition
 * (resolved from the tid's earliest row, whenever that was) and in-window
 * behaviour (page events, sessions, last path).
 *
 * Keyed on the tid, never the account, because that is the unit the Metrics
 * Contract defines a Visitor in and the only key anonymous rows have. An
 * account browsing from three browsers is therefore three rows sharing one
 * {@link accountId}; `accountId` is a display and filter attribute, not the
 * row identity. `isNew` and `accountId` replace what used to be three separate
 * tabs (new / anonymous / registered) with two orthogonal attributes — a
 * visitor can be new *and* registered, which the tabbed shape could not say.
 */
export interface IVisitorRow {
    /** The analytics tid (`candidate_uid`) — the row key and the drill-down key. */
    id: string;
    /**
     * Better Auth account id if this tid carried one at any point in the
     * window, else `null` (anonymous). Matches the Conversion metric's rule, so
     * a visitor who logs in mid-window reads as registered.
     *
     * The *latest* in-window account, not an arbitrary one: the tid cookie
     * survives logout, so one browser can sign into two accounts and an
     * unordered pick would label the same row differently between reads.
     * Note this still does not reconcile label with filter — the `accountId`
     * filter is deliberately whole-person and unwindowed, so a tid whose latest
     * account is B can appear under a filter for A. Modelling every associated
     * account is a larger design change, not a fix for the ordering.
     */
    accountId: string | null;
    /**
     * Whether the tid's global first-seen falls inside the window. Window-scoped
     * by design: "new to us during this period", the same rule the superseded
     * New Visitors table filtered on — here a flag rather than a filter, so
     * returning visitors are no longer invisible.
     */
    isNew: boolean;
    /** Global first-seen across the whole table — NOT clamped to the window. */
    firstSeen: string;
    /** Latest in-window event. */
    lastSeen: string;
    /** In-window `page` events (bootstrap rows are first touches, not views). */
    pageViews: number;
    /** Distinct paths hit in the window. */
    distinctPaths: number;
    /** Path of the latest in-window `page` event. */
    lastPath: string | null;
    /** First-touch acquisition channel (`bootstrap` rows only), or `null`. */
    channel: string | null;
    /** First-touch referrer domain, or `null` for a direct arrival. */
    referrerDomain: string | null;
    /** First-touch landing path. */
    landingPage: string | null;
    /** UTM parameters captured at first touch, or `null` when untagged. */
    utm: { source: string | null; medium: string | null; campaign: string | null; term: string | null; content: string | null } | null;
    /** Country of the latest in-window event (ISO-3166 alpha-2), or `null`. */
    country: string | null;
    /** Device category of the latest in-window event. */
    device: string;
    /**
     * Latest in-window `bot_class`, or `null` for unclassified rows. Surfaced
     * because it is stored on every row and was previously displayed nowhere —
     * leaving "is this a bot?" unanswerable without a direct ClickHouse query.
     */
    botClass: string | null;
    /**
     * First-touch salted subnet hash (16 hex chars, migration 015) — the
     * "same source?" correlation key backing the high-volume-network flag.
     */
    subnetHash: string | null;
    /**
     * First-touch salted per-client IP hash (migration 015), paired with
     * {@link subnetHash} and read from the same earliest row so the two always
     * describe one moment. Narrower than the subnet hash: it distinguishes two
     * clients behind one office or carrier network that `subnetHash` collapses
     * together. Raw IPs are never stored, so this is the finest source-identity
     * an operator can see.
     */
    ipHash: string | null;
    /**
     * Latest in-window `user_agent`, or `null` when the row carried none.
     *
     * Deliberately *latest* rather than first-touch, to agree with
     * {@link device} and {@link botClass} — both are derived from the UA and
     * both read the latest in-window row. A first-touch UA next to a
     * latest-row device would let the panel show a desktop UA above a `mobile`
     * device for a visitor who switched, and the operator could not tell which
     * one was stale.
     */
    userAgent: string | null;
}

/** A page of {@link IVisitorRow} rows plus the unpaginated visitor total. */
export interface IVisitorsPage {
    rows: IVisitorRow[];
    total: number;
}

/** Which subject column a page-hit drill-down keys on. */
export type PageHitSubject = 'tid' | 'user';

/**
 * One `page` event in a subject's clickstream drill-down. The ordered list of
 * these is the literal "every page they hit" answer the dashboard renders when
 * an operator expands a {@link IPageActivityRow}.
 */
export interface IPageHit {
    /** Server-side wall clock the page event was recorded at. */
    timestamp: string;
    /** The page path. */
    path: string;
    /** HTTP `Referer` at the time, or `null`. */
    referer: string | null;
    /** Device category. */
    device: string;
    /** Country (ISO-3166 alpha-2), or `null`. */
    country: string | null;
}

/**
 * One row of the page flow read's next-page and reached-page queries, before
 * the counts are turned into numbers. Both queries name their path column
 * `step_path` so one mapper serves them.
 */
interface IPageFlowStepRow {
    step_path: string;
    sessions: string | number;
    visitors: string | number;
}

/**
 * ClickHouse table backing every traffic event the user module records.
 *
 * Exported so module-internal collaborators (notably migration 011's
 * Phase 6 backfill) target the same table name without re-declaring the
 * literal — keeps the table name a single chokepoint rather than a
 * string scattered across files.
 */
export const TRAFFIC_EVENTS_TABLE_NAME = 'traffic_events';
const TABLE_NAME = TRAFFIC_EVENTS_TABLE_NAME;

/**
 * ClickHouse table capturing one row per served admin-managed URL redirect
 * (migration 018). Deliberately separate from `traffic_events` so redirect hits
 * stay outside the visitor/pageview Metrics Contract.
 */
export const REDIRECT_EVENTS_TABLE_NAME = 'redirect_events';

/**
 * ClickHouse table holding one row per goal a visitor reached (migration
 * 024). A sibling of `traffic_events` so no visitor or pageview read changes
 * meaning; goals are joined to page sessions at read time.
 */
export const TRAFFIC_GOAL_EVENTS_TABLE_NAME = 'traffic_goal_events';

/**
 * How far before a window the goal attribution read looks for the session a
 * goal happened in. A goal early in the window often belongs to a session
 * that started before it, and the usual one-gap widening would cut such a
 * session's start off and misread its entry hit. A day covers any realistic
 * reading session; a longer one is read from its first hit inside the scan.
 */
const GOAL_SESSION_LOOKBACK_SECONDS = 24 * 60 * 60;

/** Max rows returned by the per-pattern redirect breakdown. */
const REDIRECT_PATTERN_LIMIT = 100;

const DEFAULT_AGGREGATE_HOURS = 24;
const DEFAULT_AGGREGATE_LIMIT = 20;

/**
 * WHERE fragment selecting human traffic for the `excludeBots` analytics
 * reads. The `Referer` header is client-supplied and commonly spoofed by
 * crawlers (google.com referrers on scanner traffic are routine), so
 * visitor/source counts that ignore `bot_class` overstate real audiences.
 * NULL rows are kept: they predate the classifier and cannot be assumed
 * to be bots.
 */
const HUMAN_ROWS_FILTER = "(bot_class = 'human' OR bot_class IS NULL)";

/**
 * Build the SQL expression that names a visit's source bucket.
 *
 * Apps open links without a referrer. Without a fallback, a visit whose link
 * said where it came from was filed under `direct`: the ChatGPT apps, for
 * example, send no referrer but keep the `utm_source=chatgpt.com` tag on every
 * link they cite. So the referrer's domain wins when there is one, the
 * lower-cased `utm_source` is used when there is not, and the in-app browser's
 * app (`source_app`, read from the User-Agent at write time) is used when
 * there is neither, which is how a visit from a Douyin caption or a WeChat
 * chat gets its name. Only a visit with none of the three reads `direct`. GA4
 * puts `utm_source` first; the referrer stays first here so a tagged link
 * shared onto another site is still credited to the site the visitor actually
 * came from, and the app comes last because a tag on the link says more about
 * where it was posted than the browser it was opened in.
 *
 * @param refererColumn - Column or alias holding the referrer URL, which
 *   differs between `bootstrap` rows (`referer`) and derived sessions
 *   (`entry_referer`).
 * @param utmSourceColumn - Column or alias holding the same visit's
 *   `utm_source`.
 * @param sourceAppColumn - Column or alias holding the same visit's
 *   `source_app`.
 * @returns A SQL expression yielding a referrer domain, a `utm_source`, a
 *   source app, or `'direct'`.
 */
function sourceBucketExpr(refererColumn: string, utmSourceColumn: string, sourceAppColumn: string): string {
    return `multiIf(
        ${refererColumn} IS NOT NULL AND ${refererColumn} != '', domain(${refererColumn}),
        ${utmSourceColumn} IS NOT NULL AND ${utmSourceColumn} != '', lower(${utmSourceColumn}),
        ${sourceAppColumn} IS NOT NULL AND ${sourceAppColumn} != '', ${sourceAppColumn},
        'direct')`;
}

/**
 * Classify a session-scoped source bucket into an acquisition channel.
 *
 * The bucket name is a domain or a `utm_source`, and the classifier's domain
 * lists match either (ChatGPT tags its links with its own domain). The stored
 * write-time `channel` is not reachable here: it lives on `bootstrap` rows,
 * and a session-scoped read groups `page` rows. The cost is paid detection —
 * an auto-tagged ad click carries a `gclid` whose value is never stored, so it
 * reads `organic` off its google.com referrer. A bucket named by its source
 * app (`douyin`) is not a domain, so it is passed as no referrer; otherwise
 * the classifier reads the app's name as a referrer and files the bucket
 * under referral before it reaches the source app. Shared by the source panel
 * and the goal attribution read so a bucket badges the same in both.
 *
 * @param source - The bucket name from {@link sourceBucketExpr}.
 * @param medium - A `utm_medium` from one of the bucket's referrer-less sessions, else null.
 * @param app - A `source_app` from one of the bucket's referrer-less sessions, else null.
 * @returns The bucket's channel.
 */
function sourceBucketChannel(source: string, medium: string | null, app: string | null): TrafficChannel {
    return classifyChannel({
        refererDomain: source === 'direct' || (app !== null && source === app) ? null : source,
        utmMedium: medium,
        sourceApp: app
    });
}

/**
 * Build the WHERE predicate that selects visits carrying any UTM tag.
 *
 * Requiring `utm_campaign` hid every visit tagged with a source alone, and
 * that is how AI assistants tag their links (`utm_source=chatgpt.com` with no
 * campaign). A visit counts as tagged when any of source, medium, or campaign
 * is present.
 *
 * @param prefix - Column-name prefix, `''` for raw `traffic_events` rows or
 *   `'entry_'` for derived sessions, which project the entry hit's values as
 *   `entry_utm_*`.
 */
function utmTaggedPredicate(prefix: string): string {
    return `(${prefix}utm_source IS NOT NULL OR ${prefix}utm_medium IS NOT NULL OR ${prefix}utm_campaign IS NOT NULL)`;
}

/**
 * Inactivity gap that closes a derived session, in seconds. Thirty minutes
 * is the industry-default session definition (GA4, Matomo, Plausible), so
 * TronRelic's session counts stay comparable to external tooling. Sessions
 * are *derived* in ClickHouse from the `page` event stream (see
 * {@link TrafficService.derivedSessionsSql}) rather than emitted by client
 * beacons — beacon-based session ends are lossy (tab kills, mobile
 * backgrounding), and a derived model recomputes retroactively over the
 * table's full history.
 */
const SESSION_GAP_SECONDS = 30 * 60;

/**
 * Canonical Unique Visitor rule: a visitor is a tid that emitted at least one
 * `page` event in the window — a client that ran JavaScript. Cookieless bots
 * mint a fresh tid on every request but never run JS, so they never emit a
 * `page` event; requiring one removes them from every visitor metric without
 * depending on User-Agent classification, and it is simultaneously the "no-JS"
 * bot signal for visitor counts. Bootstrap-only tids (no page event) still
 * appear in the raw `bot_class` breakdowns on the Crawlers tab — they are
 * simply not *visitors*. Reads that scan `page` rows express the rule inline as
 * `uniqExactIf(candidate_uid, event_type = 'page')`; reads restricted to
 * non-`page` rows (the `bootstrap`-only source/landing/campaign reads) AND in
 * {@link TrafficService.pageVisitorMembership}.
 */

/**
 * Minimum in-window request count from a single /24 (IPv4) or /48 (IPv6)
 * network for {@link TrafficService.getHighVolumeSubnets} to flag it as a
 * possible automated source. This is an *annotation* threshold only — flagged
 * networks are surfaced to the operator, never auto-excluded from human visitor
 * counts, because legitimate shared egress points (offices, VPNs, universities,
 * mobile carriers) also concentrate many real visitors behind one network.
 * Deliberately high so the flag reads as "worth a look", not "definitely a bot".
 */
const HIGH_VOLUME_SUBNET_MIN_REQUESTS = 500;

/**
 * ClickHouse-backed traffic events store.
 *
 * Acquire via `TrafficService.setDependencies(...)` once during
 * `TrafficModule.init()`, then `TrafficService.getInstance()` in callers.
 */
export class TrafficService {
    private static instance: TrafficService | null = null;

    /**
     * The operator ignore list, in two cached forms. `ignoredUserIds` is the raw
     * Better Auth account list from Mongo; `ignoredCandidateUids` is the resolved
     * "whole person" tid set — every `candidate_uid` that has ever logged in as
     * one of those accounts. The exclusion injects both as literals, never a
     * subquery: `candidate_uid` is the second column of the table's
     * `ORDER BY (timestamp, candidate_uid)` sort key (migration 010), so a
     * literal `candidate_uid NOT IN (…)` is index-friendly, whereas a
     * `WHERE user_id IN (…)` subquery would scan unindexed `user_id` across the
     * whole table on *every* read. The account literal only tests rows the
     * window already selected, so it adds no scan. Both empty means "exclude
     * nobody".
     */
    private ignoredUserIds: string[] = [];
    private ignoredCandidateUids: string[] = [];

    /**
     * Set forms of the two lists above, kept in step with them so
     * {@link isIgnored} answers per-request checks from other components in
     * constant time instead of scanning an array on every request.
     */
    private ignoredUserIdSet: ReadonlySet<string> = new Set();
    private ignoredCandidateUidSet: ReadonlySet<string> = new Set();

    private constructor(
        private readonly clickhouse: IClickHouseService | undefined,
        private readonly logger: ISystemLogService
    ) {}

    /**
     * Replace the ignore list and resolve its whole-person tid set once. Called
     * by the traffic module at bootstrap and by the admin controller after an
     * add/remove — the *only* moments the list changes — so the expensive
     * `user_id`-keyed scan runs here (once per mutation) instead of inside every
     * dashboard read. Reads then filter against the cached literal tid set,
     * which prunes on the sort key. A browser that first logs in as an ignored
     * account after this runs is added to the set by {@link noteIgnoredLogin}
     * on its first logged-in event, so the set does not wait for the next
     * refresh. On a resolution error the previous tid set is kept (best-effort),
     * matching the "re-syncs on next boot" contract of the controller cache
     * refresh.
     *
     * @param ids - The full set of Better Auth account ids to exclude.
     */
    public async setIgnoredUserIds(ids: string[]): Promise<void> {
        this.ignoredUserIds = ids;
        this.ignoredUserIdSet = new Set(ids);
        if (!this.clickhouse || ids.length === 0) {
            this.ignoredCandidateUids = [];
            this.ignoredCandidateUidSet = new Set();
            return;
        }
        // Unwindowed by design — a tid that logged in as an ignored account at
        // ANY point must be excluded, so this resolution cannot be time-bounded.
        // It runs once per list change, not once per read, which is what makes
        // the unindexed user_id scan affordable.
        const sql = `SELECT DISTINCT candidate_uid FROM ${TABLE_NAME} WHERE user_id IN ({ignoredUserIds:Array(String)})`;
        try {
            const rows = await this.clickhouse.query<{ candidate_uid: string }>(sql, { ignoredUserIds: ids });
            this.ignoredCandidateUids = rows.map(r => r.candidate_uid);
            this.ignoredCandidateUidSet = new Set(this.ignoredCandidateUids);
        } catch (error) {
            this.logger.warn({ error }, 'Failed to resolve ignored candidate_uids; keeping previous exclusion set');
        }
    }

    /**
     * Whether a visitor is on the operator ignore list, by the same
     * whole-person rule the dashboard reads apply. Lets components outside
     * this module, such as a plugin counting outbound clicks, skip ignored
     * visitors without repeating the resolution done in
     * {@link setIgnoredUserIds}.
     *
     * The user id is checked directly against the account list, so a
     * logged-in ignored visitor is matched even when their tid was first seen
     * after the last refresh. The tid is checked against the resolved set, so
     * the same person is matched on anonymous requests too.
     *
     * @param subject - The visitor's Better Auth user id and `tronrelic_tid`
     *   value as the caller found them; either may be missing.
     * @returns True when either identifier belongs to an ignored person.
     */
    public isIgnored(subject: ITrafficIgnoreSubject): boolean {
        const userIgnored = typeof subject.userId === 'string' && this.ignoredUserIdSet.has(subject.userId);
        // ClickHouse serializes the `candidate_uid` UUID column into the resolved
        // set in canonical lowercase, but the tid cookie's format check is
        // case-insensitive and keeps whatever case arrived. Lower-case the supplied
        // tid before the lookup so an uppercase-but-valid cookie still matches its
        // ignored account, instead of silently being counted.
        const tidIgnored = typeof subject.tid === 'string' && this.ignoredCandidateUidSet.has(subject.tid.toLowerCase());
        return userIgnored || tidIgnored;
    }

    /**
     * Add a browser to the ignored tid set the moment it is seen logged in as
     * an ignored account. Without this, the set only grows when
     * {@link setIgnoredUserIds} runs (at boot and on each list edit), so an
     * operator who opened a new browser, cleared cookies, or used a private
     * window was counted in every dashboard figure until the next restart.
     *
     * The ingestion path calls this for every event that carries an account,
     * so it must stay cheap: two set lookups, and an array copy only the first
     * time a browser is added. No ClickHouse query runs. Because the read
     * filter is applied at read time, adding the tid also removes the
     * browser's earlier anonymous rows from every figure.
     *
     * If a list refresh is in flight when this runs, the refresh replaces the
     * set with what ClickHouse held when it queried, which may not include the
     * row being written. The browser's next logged-in event adds it back, and
     * the account-id literal in {@link ignoredUsersExclusion} excludes its
     * logged-in rows in the meantime.
     *
     * @param subject - The account id and `tronrelic_tid` of the event being
     *   recorded; either may be missing.
     * @returns True when the tid was newly added, so a caller or test can tell
     *   a first sighting from a repeat one.
     */
    public noteIgnoredLogin(subject: ITrafficIgnoreSubject): boolean {
        let added = false;
        if (typeof subject.userId === 'string' && typeof subject.tid === 'string' && this.ignoredUserIdSet.has(subject.userId)) {
            const tid = subject.tid.toLowerCase();
            if (!this.ignoredCandidateUidSet.has(tid)) {
                // Replace rather than mutate, so a read that already took the
                // previous array as a bound parameter keeps a consistent value.
                this.ignoredCandidateUids = [...this.ignoredCandidateUids, tid];
                this.ignoredCandidateUidSet = new Set(this.ignoredCandidateUids);
                added = true;
            }
        }
        return added;
    }

    /**
     * The always-on "whole person" exclusion for the ignore list. Filters out
     * every row of any resolved ignored tid — including that tid's anonymous,
     * pre-login rows — via a literal `candidate_uid NOT IN (…)` against the
     * cached set (see {@link setIgnoredUserIds} for how it is resolved and why a
     * literal beats a per-read subquery). It also filters out every row
     * carrying an ignored account id, so a logged-in row is excluded even when
     * its browser is not yet in the tid set. `ifNull` keeps anonymous rows,
     * whose `user_id` is NULL and would otherwise make `NOT IN` drop them.
     * Each part is left out when its list is empty (an `IN ()` would be
     * invalid SQL), so the common path adds no cost.
     *
     * Every caller applies the fragment to a scan of `traffic_events` or
     * `traffic_goal_events`, both of which carry `candidate_uid` and
     * `user_id`.
     *
     * @returns The leading-AND fragment and its bound params, ready to append
     *   to any WHERE clause over those two tables.
     */
    private ignoredUsersExclusion(): { fragment: string; params: Record<string, unknown> } {
        let fragment = '';
        const params: Record<string, unknown> = {};
        if (this.ignoredCandidateUids.length > 0) {
            fragment += ' AND candidate_uid NOT IN ({ignoredCandidateUids:Array(String)})';
            params.ignoredCandidateUids = this.ignoredCandidateUids;
        }
        if (this.ignoredUserIds.length > 0) {
            fragment += " AND ifNull(user_id, '') NOT IN ({ignoredUserIds:Array(String)})";
            params.ignoredUserIds = this.ignoredUserIds;
        }
        return { fragment, params };
    }

    /**
     * Initialize the singleton with dependencies.
     *
     * `clickhouse` is `undefined` when the deployment did not configure
     * `CLICKHOUSE_HOST`. The service stays usable in that mode — every
     * write is dropped, every read returns `[]`. Operators see the
     * single info-level log on init and choose whether the missing
     * analytics matters for their environment.
     */
    public static setDependencies(
        clickhouse: IClickHouseService | undefined,
        logger: ISystemLogService
    ): void {
        if (!TrafficService.instance) {
            TrafficService.instance = new TrafficService(clickhouse, logger);
            if (!clickhouse) {
                logger.info(
                    'TrafficService initialized without ClickHouse — traffic events will not be recorded'
                );
            }
        }
    }

    /**
     * @throws Error if `setDependencies()` has not been called first.
     */
    public static getInstance(): TrafficService {
        if (!TrafficService.instance) {
            throw new Error('TrafficService.setDependencies() must be called before getInstance()');
        }
        return TrafficService.instance;
    }

    /**
     * Reset singleton instance. Tests only.
     */
    public static resetInstance(): void {
        TrafficService.instance = null;
    }

    /**
     * True when ClickHouse is available and writes will succeed.
     */
    public isEnabled(): boolean {
        return this.clickhouse !== undefined;
    }

    /**
     * Record one traffic event. Fire-and-forget: returns synchronously
     * once the insert is dispatched, never blocks the request handler.
     * Errors are logged via the attached `.catch()` and additionally
     * surface via the async-insert error poller in `ClickHouseService`.
     */
    recordEvent(event: ITrafficEvent): void {
        if (!this.clickhouse) {
            return;
        }

        this.clickhouse.insert(TABLE_NAME, [serializeEvent(event)]).catch((error) => {
            this.logger.warn({ error, eventType: event.event_type }, 'Failed to record traffic event');
        });
    }

    /**
     * Record one served-redirect hit. Fire-and-forget, mirroring
     * {@link recordEvent}: returns synchronously once the insert is dispatched,
     * never blocks the caller, and no-ops when ClickHouse is unavailable. The
     * row lands in `redirect_events`, isolated from `traffic_events` so redirect
     * traffic never touches the visitor/pageview Metrics Contract.
     *
     * @param input - Pre-resolved hit fields from the redirects controller.
     */
    recordRedirectHit(input: IRedirectHitInput): void {
        if (!this.clickhouse) {
            return;
        }

        const row = {
            timestamp: formatClickHouseDateTime64Utc(new Date()),
            pattern: input.pattern,
            path: input.path,
            destination: input.destination,
            permanent: input.permanent ? 1 : 0,
            bot_class: input.botClass,
            country: input.country ?? ''
        };
        this.clickhouse.insert(REDIRECT_EVENTS_TABLE_NAME, [row]).catch((error) => {
            this.logger.warn({ error, pattern: input.pattern }, 'Failed to record redirect hit');
        });
    }

    /**
     * Record one goal event in `traffic_goal_events`.
     *
     * Awaited rather than fire-and-forget, because `ITrafficGoals.recordGoal`
     * promises to resolve once the event is handed to the store. With the
     * async-insert settings `ClickHouseService` uses, that is the moment the
     * server buffers the row, so the caller does not wait for a flush. A
     * storage failure is logged and swallowed: the caller is usually serving
     * the visitor a redirect, and a lost analytics row must not break it.
     * Without ClickHouse this resolves without recording, as the contract says.
     *
     * @param event - The built goal row, from `buildTrafficGoalEvent`.
     * @returns Resolves once the insert is accepted or has failed and been logged.
     */
    async recordGoalEvent(event: ITrafficGoalEvent): Promise<void> {
        if (this.clickhouse) {
            // `cf_region` is left out while null so goals keep recording before migration 026.
            const row = omitNullColumns({ ...event, timestamp: formatClickHouseDateTime64Utc(event.timestamp) }, ['cf_region']);
            try {
                await this.clickhouse.insert(TRAFFIC_GOAL_EVENTS_TABLE_NAME, [row]);
            } catch (error) {
                this.logger.warn({ error, goal: event.goal }, 'Failed to record goal event');
            }
        }
    }

    /**
     * Return the earliest events recorded for a candidate UUID, oldest
     * first. Used by Phase 3's first-touch backfill on `startSession`:
     * pull the cookieless rows that landed before the user's JS started
     * the session, prefer those values over the post-hydration payload.
     *
     * Returns `[]` when ClickHouse is unavailable so callers can simply
     * fall back to whatever data they were going to use anyway.
     */
    async getEventsForUser(
        candidateUid: string,
        options: IGetEventsForUserOptions = {}
    ): Promise<ITrafficEvent[]> {
        if (!this.clickhouse) {
            return [];
        }

        const { limit = 50, eventTypes } = options;

        const eventFilter = eventTypes && eventTypes.length > 0
            ? 'AND event_type IN ({eventTypes:Array(String)})'
            : '';

        // Explicit column list (rather than SELECT *) so a future schema
        // addition we don't intend to read won't auto-bleed into our type.
        const sql = `
            SELECT
                event_type,
                timestamp,
                candidate_uid,
                user_id,
                referral_code,
                duration_ms,
                path,
                referer,
                original_referrer,
                user_agent,
                accept_language,
                country,
                device,
                bot_class,
                utm_source,
                utm_medium,
                utm_campaign,
                utm_term,
                utm_content,
                sec_ch_ua,
                sec_ch_ua_mobile,
                sec_ch_ua_platform,
                sec_fetch_dest,
                sec_fetch_mode,
                sec_fetch_site,
                cf_ray,
                cf_ipcountry,
                ip_hash,
                subnet_hash,
                channel,
                asn,
                source_app
            FROM ${TABLE_NAME}
            WHERE candidate_uid = {candidateUid:UUID}
            ${eventFilter}
            ORDER BY timestamp ASC
            LIMIT {limit:UInt32}
        `;

        const params: Record<string, unknown> = { candidateUid, limit };
        if (eventTypes && eventTypes.length > 0) {
            params.eventTypes = eventTypes;
        }

        try {
            const rows = await this.clickhouse.query<TrafficEventRow>(sql, params);
            return rows.map(deserializeEvent);
        } catch (error) {
            this.logger.warn({ error, candidateUid }, 'Failed to read traffic events');
            return [];
        }
    }

    /**
     * List individual `traffic_events` rows over a window, filtered and paged.
     *
     * The aggregate reads answer "how much" but hide the pattern a diagnosis
     * needs: two browsers arriving together, or one source walking the newest
     * posts every few hours, only shows up row by row. This read returns those
     * rows directly.
     *
     * It goes through {@link rangeParams}, so the operator ignore list and the
     * optional country scope apply exactly as they do on the dashboard. No bot
     * filter is applied by default, because automated traffic is usually what
     * the caller is looking for; pass `filter.botClass` to narrow.
     *
     * Returns an empty page when ClickHouse is unavailable or the query fails,
     * including before migration 019 has added the `asn` column.
     *
     * @param range - Inclusive window, plus an optional country.
     * @param filter - Narrowing filters, already validated by the caller.
     * @param limit - Rows to return; the caller caps it.
     * @param offset - Rows to skip, for paging past the first page.
     * @param order - `newest` (the default) or `oldest` first.
     * @returns The page of rows and whether more matched.
     */
    async listTrafficEvents(
        range: IAnalyticsDateRange,
        filter: ITrafficEventFilter,
        limit: number,
        offset: number,
        order: 'newest' | 'oldest' = 'newest'
    ): Promise<ITrafficEventListPage> {
        let page: ITrafficEventListPage = { rows: [], hasMore: false };
        const clickhouse = this.clickhouse;
        if (clickhouse) {
            page = await this.queryTrafficEventPage(clickhouse, range, filter, limit, offset, order);
        }
        return page;
    }

    /**
     * Run the query behind {@link listTrafficEvents} and reshape its rows.
     *
     * Split out so the public method stays a single-exit guard on ClickHouse
     * being configured, while this one owns the SQL and the row mapping.
     *
     * @param clickhouse - The configured ClickHouse connection.
     * @param range - Inclusive window, plus an optional country.
     * @param filter - Narrowing filters, already validated by the caller.
     * @param limit - Rows to return.
     * @param offset - Rows to skip.
     * @param order - `newest` or `oldest` first.
     * @returns The page, or an empty page when the query fails.
     */
    private async queryTrafficEventPage(
        clickhouse: IClickHouseService,
        range: IAnalyticsDateRange,
        filter: ITrafficEventFilter,
        limit: number,
        offset: number,
        order: 'newest' | 'oldest'
    ): Promise<ITrafficEventListPage> {
        let page: ITrafficEventListPage = { rows: [], hasMore: false };
        const { clause, params } = this.rangeParams(range);
        const filters = this.eventFilterClause(filter);
        // Sort on the table's full sort key rather than on `timestamp` alone.
        // Rows sharing a millisecond have no defined order under a
        // timestamp-only sort, so a second query at a higher OFFSET could
        // return them in a different order and skip or repeat a tied row.
        const direction = order === 'oldest' ? 'ASC' : 'DESC';
        // One extra row tells us whether another page exists without a second
        // COUNT query over the same scan.
        const sql = `
            SELECT
                timestamp,
                event_type,
                path,
                candidate_uid,
                user_id IS NOT NULL AS logged_in,
                country,
                cf_ipcountry,
                cf_ray IS NOT NULL AS via_cloudflare,
                asn,
                bot_class,
                device,
                source_app,
                substring(user_agent, 1, 240) AS user_agent_trimmed,
                referer,
                original_referrer,
                channel,
                ip_hash,
                subnet_hash
            FROM ${TABLE_NAME}
            WHERE ${clause}${filters.fragment}
            ORDER BY timestamp ${direction}, candidate_uid ${direction}
            LIMIT {pageLimit:UInt32} OFFSET {pageOffset:UInt32}
        `;

        try {
            const rows = await clickhouse.query<{
                timestamp: string;
                event_type: string;
                path: string;
                candidate_uid: string;
                logged_in: number | boolean;
                country: string | null;
                cf_ipcountry: string | null;
                via_cloudflare: number | boolean;
                asn: number | null;
                bot_class: string | null;
                device: string;
                source_app: string | null;
                user_agent_trimmed: string | null;
                referer: string | null;
                original_referrer: string | null;
                channel: string | null;
                ip_hash: string | null;
                subnet_hash: string | null;
            }>(sql, { ...params, ...filters.params, pageLimit: limit + 1, pageOffset: offset });

            page = {
                rows: rows.slice(0, limit).map(row => ({
                    timestamp: clickHouseDateToIso(row.timestamp),
                    eventType: row.event_type,
                    path: row.path,
                    tid: row.candidate_uid,
                    loggedIn: Boolean(Number(row.logged_in)),
                    country: row.country,
                    cfIpCountry: row.cf_ipcountry,
                    viaCloudflare: Boolean(Number(row.via_cloudflare)),
                    asn: row.asn === null ? null : Number(row.asn),
                    botClass: row.bot_class,
                    device: row.device,
                    sourceApp: row.source_app,
                    userAgent: row.user_agent_trimmed,
                    referrerDomain: refererDomainFromUrl(
                        row.event_type === 'page' ? row.original_referrer : row.referer
                    ),
                    channel: row.channel,
                    ipHash: row.ip_hash,
                    subnetHash: row.subnet_hash
                })),
                hasMore: rows.length > limit
            };
        } catch (error) {
            this.logger.warn({ error, filter, limit, offset }, 'Failed to list traffic events');
        }
        return page;
    }

    /**
     * Group `traffic_events` rows over a window by source: one client
     * (`ip`), one network (`subnet`), or one network operator (`asn`).
     *
     * This is the first question of any automated-traffic diagnosis, "who is
     * sending the most, and what does it look like", answered without
     * reading addresses. Each row carries enough spread (distinct browsers,
     * addresses, networks, paths) and enough sampled detail (countries, ASNs,
     * bot classes, the commonest User-Agent) to tell a single noisy client
     * from a fleet. Rows whose grouping column is NULL are left out, since
     * NULL is not a source.
     *
     * Goes through {@link rangeParams} like {@link listTrafficEvents}, so the
     * ignore list and country scope apply.
     *
     * @param range - Inclusive window, plus an optional country.
     * @param filter - Narrowing filters, already validated by the caller.
     * @param groupBy - Which source column to group on.
     * @param limit - Sources to return, busiest first; the caller caps it.
     * @returns The busiest sources, or `[]` when ClickHouse is unavailable or
     *          the query fails.
     */
    async getTrafficEventSources(
        range: IAnalyticsDateRange,
        filter: ITrafficEventFilter,
        groupBy: TrafficSourceKey,
        limit: number
    ): Promise<ITrafficEventSource[]> {
        let sources: ITrafficEventSource[] = [];
        const clickhouse = this.clickhouse;
        if (clickhouse) {
            sources = await this.queryTrafficEventSources(clickhouse, range, filter, groupBy, limit);
        }
        return sources;
    }

    /**
     * Run the grouping query behind {@link getTrafficEventSources} and reshape
     * its rows.
     *
     * Split out for the same reason as {@link queryTrafficEventPage}: the
     * public method is only the guard on ClickHouse being configured.
     *
     * @param clickhouse - The configured ClickHouse connection.
     * @param range - Inclusive window, plus an optional country.
     * @param filter - Narrowing filters, already validated by the caller.
     * @param groupBy - Which source column to group on.
     * @param limit - Sources to return, busiest first.
     * @returns The busiest sources, or `[]` when the query fails.
     */
    private async queryTrafficEventSources(
        clickhouse: IClickHouseService,
        range: IAnalyticsDateRange,
        filter: ITrafficEventFilter,
        groupBy: TrafficSourceKey,
        limit: number
    ): Promise<ITrafficEventSource[]> {
        let sources: ITrafficEventSource[] = [];
        const column = SOURCE_KEY_COLUMNS[groupBy];
        const { clause, params } = this.rangeParams(range);
        const filters = this.eventFilterClause(filter);
        const sql = `
            SELECT
                toString(${column}) AS key,
                count() AS events,
                countIf(event_type = 'page') AS page_events,
                uniqExact(candidate_uid) AS distinct_tids,
                uniqExact(ip_hash) AS distinct_ips,
                uniqExact(subnet_hash) AS distinct_subnets,
                uniqExact(path) AS distinct_paths,
                min(timestamp) AS first_seen,
                max(timestamp) AS last_seen,
                groupUniqArray(5)(country) AS countries,
                groupUniqArray(5)(asn) AS asns,
                groupUniqArray(5)(coalesce(bot_class, 'unclassified')) AS bot_classes,
                topK(1)(substring(user_agent, 1, 240)) AS top_user_agent
            FROM ${TABLE_NAME}
            WHERE ${clause}${filters.fragment} AND ${column} IS NOT NULL
            GROUP BY key
            ORDER BY events DESC
            LIMIT {sourceLimit:UInt32}
        `;

        try {
            const rows = await clickhouse.query<{
                key: string;
                events: string | number;
                page_events: string | number;
                distinct_tids: string | number;
                distinct_ips: string | number;
                distinct_subnets: string | number;
                distinct_paths: string | number;
                first_seen: string;
                last_seen: string;
                countries: string[];
                asns: Array<string | number>;
                bot_classes: string[];
                top_user_agent: Array<string | null>;
            }>(sql, { ...params, ...filters.params, sourceLimit: limit });

            sources = rows.map(row => ({
                key: row.key,
                events: Number(row.events),
                pageEvents: Number(row.page_events),
                distinctTids: Number(row.distinct_tids),
                distinctIps: Number(row.distinct_ips),
                distinctSubnets: Number(row.distinct_subnets),
                distinctPaths: Number(row.distinct_paths),
                firstSeen: clickHouseDateToIso(row.first_seen),
                lastSeen: clickHouseDateToIso(row.last_seen),
                countries: row.countries,
                asns: row.asns.map(Number),
                botClasses: row.bot_classes,
                topUserAgent: row.top_user_agent[0] ?? null
            }));
        } catch (error) {
            this.logger.warn({ error, filter, groupBy, limit }, 'Failed to read traffic event sources');
        }
        return sources;
    }

    /**
     * Build the AND-ed WHERE fragment for an {@link ITrafficEventFilter}.
     *
     * Shared by both per-event reads so a filter means the same rows in the
     * list and in the grouping. Every value is bound as a parameter. The
     * parameter names carry an `f` prefix so they cannot collide with the
     * `since`, `until`, and `country` names {@link rangeParams} binds.
     *
     * @param filter - Validated filters; absent fields add nothing.
     * @returns A fragment starting with ` AND` (or empty) and its params.
     */
    private eventFilterClause(filter: ITrafficEventFilter): { fragment: string; params: Record<string, unknown> } {
        let fragment = '';
        const params: Record<string, unknown> = {};
        if (filter.eventType) {
            fragment += ' AND event_type = {fEventType:String}';
            params.fEventType = filter.eventType;
        }
        if (filter.ipHash) {
            fragment += ' AND ip_hash = {fIpHash:String}';
            params.fIpHash = filter.ipHash;
        }
        if (filter.subnetHash) {
            fragment += ' AND subnet_hash = {fSubnetHash:String}';
            params.fSubnetHash = filter.subnetHash;
        }
        if (filter.asn !== undefined) {
            fragment += ' AND asn = {fAsn:UInt32}';
            params.fAsn = filter.asn;
        }
        if (filter.botClass) {
            fragment += " AND coalesce(bot_class, 'unclassified') = {fBotClass:String}";
            params.fBotClass = filter.botClass;
        }
        if (filter.tid) {
            fragment += ' AND candidate_uid = {fTid:UUID}';
            params.fTid = filter.tid;
        }
        if (filter.pathPrefix) {
            fragment += ' AND startsWith(path, {fPathPrefix:String})';
            params.fPathPrefix = filter.pathPrefix;
        }
        return { fragment, params };
    }

    /**
     * Count rows grouped by `bot_class` over the lookback window. Powers
     * the headline panel of the Phase 5 admin dashboard. NULL counts are
     * preserved as a distinct bucket so operators can see classifier
     * coverage erode as pre-classifier rows roll off the window.
     *
     * Returns `[]` when ClickHouse is unavailable.
     */
    async getBotClassBreakdown(options: ITrafficAggregateOptions = {}): Promise<ITrafficAggregateBucket[]> {
        return this.aggregateByDimension('bot_class', options);
    }

    /**
     * Count rows grouped by `country` (ISO-3166 alpha-2) over the lookback
     * window. Drives the geo-distribution panel.
     */
    async getTopCountries(options: ITrafficAggregateOptions = {}): Promise<ITrafficAggregateBucket[]> {
        return this.aggregateByDimension('country', options, true);
    }

    /**
     * Count rows grouped by `path` (landing path) over the lookback
     * window. Drives the top-landing-paths panel.
     */
    async getTopPaths(options: ITrafficAggregateOptions = {}): Promise<ITrafficAggregateBucket[]> {
        return this.aggregateByDimension('path', options, true);
    }

    /**
     * Count rows grouped by `user_agent` for `bot_class = 'bot_other'`
     * only. Powers the classifier-gap panel — when a UA cluster appears
     * here, it's a candidate for an explicit rule in `bot-classifier.ts`.
     *
     * `bot_other` is the catch-all bucket where `isbot()` returned true
     * but no explicit fragment matched. Surfacing the raw UAs is the
     * operator's only feedback loop on classifier coverage.
     */
    async getBotOtherUserAgents(options: ITrafficAggregateOptions = {}): Promise<ITrafficAggregateBucket[]> {
        if (!this.clickhouse) {
            return [];
        }

        const sinceHours = options.sinceHours ?? DEFAULT_AGGREGATE_HOURS;
        const limit = options.limit ?? DEFAULT_AGGREGATE_LIMIT;

        // Clamp the user_agent column to a sane display width here rather
        // than at the controller — the dashboard never needs the full
        // 500-char raw value, and trimming saves wire bandwidth.
        const sql = `
            SELECT
                substring(user_agent, 1, 240) AS key,
                count() AS count
            FROM ${TABLE_NAME}
            WHERE timestamp > now() - INTERVAL {sinceHours:UInt32} HOUR
              AND bot_class = 'bot_other'
              AND user_agent IS NOT NULL
            GROUP BY key
            ORDER BY count DESC
            LIMIT {limit:UInt32}
        `;

        try {
            const rows = await this.clickhouse.query<{ key: string | null; count: string | number }>(
                sql,
                { sinceHours, limit }
            );
            return rows.map(r => ({ key: r.key, count: Number(r.count) }));
        } catch (error) {
            this.logger.warn({ error, sinceHours, limit }, 'Failed to read bot_other UA aggregate');
            return [];
        }
    }

    /**
     * Daily row counts per non-human `bot_class` over the lookback window.
     * Powers the crawler-trend chart: one point per day, each carrying a
     * per-class count map.
     *
     * Rows classified `'human'` are excluded at the query. The Crawlers tab is
     * a bot-visibility surface, not a comparison surface — human traffic has
     * its own dashboards, and mixing it in here both misstates the tab's
     * purpose and lets the (much larger) human series flatten every crawler
     * series against the axis. NULL classes are *kept*, folded into
     * `'unclassified'`: unlike the analytics reads' `HUMAN_ROWS_FILTER`, which
     * treats NULL as human, this surface treats it as unknown so classifier
     * coverage gaps stay visible.
     *
     * The pivot from `(day, klass, count)` rows into per-day maps happens in
     * JS — keeping the SQL a plain two-dimension GROUP BY mirrors the other
     * aggregate reads and avoids ClickHouse map functions.
     *
     * Returns `[]` when ClickHouse is unavailable or the query fails.
     *
     * @param options - Lookback window (`sinceHours`).
     * @returns One point per day with per-bot-class counts, oldest first.
     */
    async getBotClassTimeSeries(options: ITrafficAggregateOptions = {}): Promise<IBotClassDailyPoint[]> {
        if (!this.clickhouse) {
            return [];
        }

        const sinceHours = options.sinceHours ?? DEFAULT_AGGREGATE_HOURS;

        const sql = `
            SELECT
                toDate(timestamp) AS day,
                coalesce(bot_class, 'unclassified') AS klass,
                count() AS count
            FROM ${TABLE_NAME}
            WHERE timestamp > now() - INTERVAL {sinceHours:UInt32} HOUR
              AND coalesce(bot_class, 'unclassified') != 'human'
            GROUP BY day, klass
            ORDER BY day ASC
        `;

        try {
            const rows = await this.clickhouse.query<{ day: string; klass: string; count: string | number }>(
                sql,
                { sinceHours }
            );

            const byDay = new Map<string, Record<string, number>>();
            for (const row of rows) {
                const day = String(row.day);
                const counts = byDay.get(day) ?? {};
                counts[row.klass] = Number(row.count);
                byDay.set(day, counts);
            }
            return Array.from(byDay.entries()).map(([day, counts]) => ({ day, counts }));
        } catch (error) {
            this.logger.warn({ error, sinceHours }, 'Failed to read bot_class time series');
            return [];
        }
    }

    /**
     * Top paths hit by one specific `bot_class` over the lookback window.
     * Powers the "which pages do AI crawlers actually fetch" panel.
     *
     * `botClass` is bound as a query parameter — it originates from the
     * request and must never be interpolated. The controller additionally
     * validates it against the known `BotClass` set before calling. NULL
     * rows are folded to `'unclassified'` in the comparison (mirroring
     * `getBotClassTimeSeries`) so the synthetic bucket the trend chart
     * surfaces is drillable here too.
     *
     * Returns `[]` when ClickHouse is unavailable or the query fails.
     *
     * @param botClass - Bot class to filter on (e.g. `'ai_crawler'`).
     * @param options - Lookback window and row limit.
     * @returns Path buckets ordered by hit count, highest first.
     */
    async getPathsByBotClass(
        botClass: string,
        options: ITrafficAggregateOptions = {}
    ): Promise<ITrafficAggregateBucket[]> {
        if (!this.clickhouse) {
            return [];
        }

        const sinceHours = options.sinceHours ?? DEFAULT_AGGREGATE_HOURS;
        const limit = options.limit ?? DEFAULT_AGGREGATE_LIMIT;

        const sql = `
            SELECT
                path AS key,
                count() AS count
            FROM ${TABLE_NAME}
            WHERE timestamp > now() - INTERVAL {sinceHours:UInt32} HOUR
              AND coalesce(bot_class, 'unclassified') = {botClass:String}
              AND path != ''
            GROUP BY key
            ORDER BY count DESC
            LIMIT {limit:UInt32}
        `;

        try {
            const rows = await this.clickhouse.query<{ key: string | null; count: string | number }>(
                sql,
                { sinceHours, limit, botClass }
            );
            return rows.map(r => ({ key: r.key, count: Number(r.count) }));
        } catch (error) {
            this.logger.warn({ error, botClass, sinceHours, limit }, 'Failed to read per-bot-class paths');
            return [];
        }
    }

    /**
     * Generic GROUP BY count for low-cardinality dimensions. `dimension`
     * is interpolated directly into the SQL because the column name
     * cannot be a parameter; callers MUST pass a hardcoded literal.
     * `excludeNull` is on for top-N reads where a `null` row would
     * dominate the chart with little analytic value (path/country are
     * mostly populated; bot_class is interesting precisely because of
     * its NULL bucket).
     */
    private async aggregateByDimension(
        dimension: 'bot_class' | 'country' | 'path',
        options: ITrafficAggregateOptions,
        excludeNull = false
    ): Promise<ITrafficAggregateBucket[]> {
        if (!this.clickhouse) {
            return [];
        }

        const sinceHours = options.sinceHours ?? DEFAULT_AGGREGATE_HOURS;
        const limit = options.limit ?? DEFAULT_AGGREGATE_LIMIT;
        const nullFilter = excludeNull ? `AND ${dimension} IS NOT NULL` : '';

        const sql = `
            SELECT
                ${dimension} AS key,
                count() AS count
            FROM ${TABLE_NAME}
            WHERE timestamp > now() - INTERVAL {sinceHours:UInt32} HOUR
            ${nullFilter}
            GROUP BY key
            ORDER BY count DESC
            LIMIT {limit:UInt32}
        `;

        try {
            const rows = await this.clickhouse.query<{ key: string | null; count: string | number }>(
                sql,
                { sinceHours, limit }
            );
            return rows.map(r => ({ key: r.key, count: Number(r.count) }));
        } catch (error) {
            this.logger.warn({ error, dimension, sinceHours, limit }, 'Failed to read traffic aggregate');
            return [];
        }
    }

    /**
     * Build the WHERE fragment + params for an inclusive date window.
     *
     * Timestamps are formatted in ClickHouse's native `DateTime64(3)` UTC form
     * and bound as `String` params, parsed back with `parseDateTimeBestEffort`
     * so the comparison is timezone-stable regardless of node.
     *
     * @param range - Inclusive window; `until` omitted means "to now".
     * @returns The SQL clause and its bound parameters.
     */
    private rangeParams(range: IAnalyticsDateRange): { clause: string; params: Record<string, unknown> } {
        const params: Record<string, unknown> = { since: formatClickHouseDateTime64Utc(range.since) };
        let clause = 'timestamp >= parseDateTimeBestEffort({since:String})';
        if (range.until) {
            params.until = formatClickHouseDateTime64Utc(range.until);
            clause += ' AND timestamp <= parseDateTimeBestEffort({until:String})';
        }
        // The ignore-list exclusion rides on every read that funnels through
        // rangeParams — the whole analytics/visitors surface — so ignored
        // accounts vanish from all of it in one place. The membership subquery
        // in pageVisitorMembership inherits it too: it reuses this clause, so a
        // tid excluded here cannot re-qualify as a visitor there.
        const excluded = this.ignoredUsersExclusion();
        clause += excluded.fragment;
        Object.assign(params, excluded.params);
        // The country scope rides the same chokepoint for the same reason:
        // every read built on this clause, including the membership subquery,
        // narrows to the requested country without a per-read change.
        const scoped = this.countryScope(range);
        clause += scoped.fragment;
        Object.assign(params, scoped.params);
        return { clause, params };
    }

    /**
     * Build the optional country filter for an analytics window.
     *
     * Lets a caller ask "where do visitors from Korea come from" without a
     * separate query per read. The value is bound as a parameter rather than
     * spliced into the SQL, so an unexpected string cannot change the query.
     *
     * @param range - The window; its `country`, when set, selects the rows.
     * @returns A leading-AND fragment and its params, both empty when no
     *          country was requested.
     */
    private countryScope(range: IAnalyticsDateRange): { fragment: string; params: Record<string, unknown> } {
        if (!range.country) {
            return { fragment: '', params: {} };
        }
        return { fragment: ' AND country = {country:String}', params: { country: range.country } };
    }

    /**
     * Membership WHERE fragment enforcing the canonical Unique Visitor rule:
     * `candidate_uid` must have emitted a `page` event in the window (ran JS).
     * AND this into a read whose scan is restricted to non-`page` rows — the
     * `bootstrap`-only source/landing/campaign/source-details reads — so their
     * visitor counts still drop cookieless bots. Reads that already scan `page`
     * rows express the same rule inline as
     * `uniqExactIf(candidate_uid, event_type = 'page')` and need no membership.
     *
     * The subquery reuses the caller's already-bound window params
     * (`{since}`/`{until}`) and the same bot filter, so with bots excluded a
     * visitor must have a *human* page event. See the canonical-visitor note by
     * {@link SESSION_GAP_SECONDS} and {@link HUMAN_ROWS_FILTER}.
     *
     * The goal reads apply the same rule to the tids on goal rows, so a goal's
     * visitor count means what every other visitor count means.
     *
     * @param windowClause - The timestamp window clause from {@link rangeParams}.
     * @param botFilter - The pre-built bot-filter fragment (may be empty).
     * @param column - The outer column holding the tid to test; `candidate_uid`
     *   except where a join has renamed it.
     * @returns A `<column> IN (…)` fragment (no leading AND).
     */
    private pageVisitorMembership(windowClause: string, botFilter: string, column = 'candidate_uid'): string {
        return `${column} IN (
            SELECT DISTINCT candidate_uid FROM ${TABLE_NAME}
            WHERE ${windowClause}${botFilter} AND event_type = 'page'
        )`;
    }

    /**
     * Build the WHERE fragment, session-start HAVING, and params that scope
     * derived sessions to a window with start-attribution semantics.
     *
     * The scan's lower bound is widened by one session gap so a session
     * already running at the window boundary is seen with its true start —
     * which the HAVING then excludes, attributing the session to the window
     * containing its start (GA4's rule). Without the widening, the same
     * boundary-straddling session would count once in each adjacent KPI
     * window; without the HAVING, the widened rows would leak in.
     *
     * @param range - Inclusive date window.
     * @param botFilter - Pre-built bot-filter fragment (may be empty).
     * @param lookbackSeconds - How far before the window the scan starts. One
     *   session gap for reads that count sessions starting in the window; the
     *   goal attribution read passes a longer one because it looks up the
     *   session already running when a goal fired.
     * @returns WHERE for {@link derivedSessionsSql}, the HAVING fragment,
     *   and the bound params (`sinceWidened` + the normal range params).
     */
    private sessionRangeParams(
        range: IAnalyticsDateRange,
        botFilter: string,
        lookbackSeconds = SESSION_GAP_SECONDS
    ): { where: string; having: string; params: Record<string, unknown> } {
        const { params } = this.rangeParams(range);
        params.sinceWidened = formatClickHouseDateTime64Utc(new Date(range.since.getTime() - lookbackSeconds * 1000));
        let where = 'timestamp >= parseDateTimeBestEffort({sinceWidened:String})';
        if (range.until) {
            where += ' AND timestamp <= parseDateTimeBestEffort({until:String})';
        }
        // Derived sessions build a fresh window instead of reusing rangeParams'
        // clause, so the ignore-list exclusion must be re-applied here — without
        // it session KPIs (count, duration, bounce) keep counting ignored
        // operators even though visitor/pageview counts drop them. The param is
        // already bound in `params` (rangeParams set it); only the fragment needs
        // appending, so no per-read subquery returns.
        const excluded = this.ignoredUsersExclusion();
        // Same for the country scope: its param is already bound by
        // rangeParams, so only the fragment is appended.
        const scoped = this.countryScope(range);
        // session_start <= until holds automatically — the scan admits no row
        // past the upper bound — so only the lower bound needs the HAVING.
        return { where: `${where}${botFilter}${excluded.fragment}${scoped.fragment}`, having: 'session_start >= parseDateTimeBestEffort({since:String})', params };
    }

    /**
     * Build the derived-session subquery: one row per (visitor, session)
     * with page count and duration, sessionized from the `page` event
     * stream by the {@link SESSION_GAP_SECONDS} inactivity rule.
     *
     * Sessions are derived at read time — never stored — so the definition
     * lives in exactly one place and recomputes over historical rows. A
     * session's duration is last-hit minus first-hit (a single-page session
     * is 0s); a bounce is a single-page session, the standard definition.
     *
     * The window-function `lagInFrame` yields the type default (epoch) for
     * each visitor's first row, which the gap test reads as "new session".
     *
     * @param where - WHERE fragment scoping which rows sessionize (range,
     *   bot filter, cohort). The `event_type = 'page'` restriction is
     *   appended here — only interactive navigations form sessions.
     *   Windowed callers should pass {@link sessionRangeParams}'s widened
     *   fragment so boundary sessions carry their true start.
     * @param havingSessionStart - Optional HAVING fragment on the aggregated
     *   `session_start`, used with the widened scan to attribute each
     *   session to the window containing its start.
     * @param projections - Extra columns, each opt-in because most session
     *   callers only need counts and durations, and every extra column widens
     *   the scan for all of them. `includeAcquisition` adds the entry hit's geo,
     *   device, and UTM campaign, which the source drill-down needs to break a
     *   session cohort down. `includeHitSequence` adds `hit_sequence`, the
     *   session's `(timestamp, path)` hits in time order, which the page flow
     *   read needs to see what came after a page. The entry hit's `utm_source`,
     *   `utm_medium`, and `source_app` are always projected, because
     *   {@link sessionSourceExpr} needs them to name the session's source.
     * @returns SELECT statement usable as a FROM subquery.
     */
    private derivedSessionsSql(
        where: string,
        havingSessionStart?: string,
        projections: { includeAcquisition?: boolean; includeHitSequence?: boolean } = {}
    ): string {
        // Nullable columns go through `argMin(tuple(x), timestamp).1` — argMin
        // cannot take a Nullable argument directly on the pinned ClickHouse
        // version, and the one-element tuple is the standard way around it.
        const includeAcquisition = projections.includeAcquisition === true;
        const acquisitionAggregates = includeAcquisition ? `,
                argMin(tuple(country), timestamp).1 AS entry_country,
                argMin(tuple(device), timestamp).1 AS entry_device,
                argMin(tuple(utm_campaign), timestamp).1 AS entry_utm_campaign` : '';
        // Sorting the tuples orders hits by time, and by path between hits that
        // share a millisecond, so one session always yields the same sequence.
        const hitSequenceAggregate = projections.includeHitSequence === true ? `,
                arraySort(groupArray((timestamp, path))) AS hit_sequence` : '';
        // Trailing comma, not leading: this fragment is interpolated *after* a
        // column that already ends in one and *before* the window function, so a
        // leading comma renders `original_referrer,, country … utm_campaign
        // sum(is_new)` — one separator doubled, the next missing. ClickHouse
        // rejects that outright, and because the source drill-down is the only
        // caller passing `includeAcquisition`, it failed alone and silently: the
        // read logs and returns its empty shell, so the expanded panel showed
        // zeroes and no landing pages beneath a non-empty aggregate row.
        const acquisitionColumns = includeAcquisition ? `
                    country,
                    device,
                    utm_campaign,` : '';
        return `
            SELECT
                candidate_uid,
                session_seq,
                min(timestamp) AS session_start,
                max(timestamp) AS session_end,
                count() AS page_count,
                dateDiff('second', min(timestamp), max(timestamp)) AS duration_s,
                argMin(path, timestamp) AS entry_path,
                argMin(tuple(original_referrer), timestamp).1 AS entry_referer,
                argMin(tuple(utm_source), timestamp).1 AS entry_utm_source,
                argMin(tuple(utm_medium), timestamp).1 AS entry_utm_medium,
                argMin(tuple(source_app), timestamp).1 AS entry_source_app${acquisitionAggregates}${hitSequenceAggregate}
            FROM (
                SELECT
                    candidate_uid,
                    timestamp,
                    path,
                    original_referrer,
                    utm_source,
                    utm_medium,
                    source_app,${acquisitionColumns}
                    sum(is_new) OVER (PARTITION BY candidate_uid ORDER BY timestamp ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS session_seq
                FROM (
                    SELECT
                        candidate_uid,
                        timestamp,
                        path,
                        original_referrer,
                        utm_source,
                        utm_medium,
                        source_app,${acquisitionColumns}
                        if(dateDiff('second', lagInFrame(timestamp) OVER (PARTITION BY candidate_uid ORDER BY timestamp ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW), timestamp) >= ${SESSION_GAP_SECONDS}, 1, 0) AS is_new
                    FROM ${TABLE_NAME}
                    WHERE ${where} AND event_type = 'page'
                )
            )
            GROUP BY candidate_uid, session_seq
            ${havingSessionStart ? `HAVING ${havingSessionStart}` : ''}
        `;
    }

    /**
     * Collapse a session's entry referrer to a source bucket name.
     *
     * The value read is `original_referrer` — the `document.referrer` the page
     * beacon reports — **not** the `referer` column. On a `page` row `referer`
     * is the HTTP header of the beacon's own XHR, which is always the current
     * page's URL, so grouping by it collapses every session to a self-referral.
     * `original_referrer` is the browser's actual referrer for the navigation.
     *
     * An entry hit with a referrer is credited to that referrer's domain. One
     * without a referrer but carrying `utm_source`, such as a link opened from
     * the ChatGPT app, is credited to that source. One with neither but opened
     * in a social app's in-app browser, which the User-Agent names, is
     * credited to that app. Only an entry hit with none of the three reads
     * `direct` (typed, bookmarked, or opened from an untagged link in a plain
     * browser). See {@link sourceBucketExpr}.
     *
     * Takes no arguments: {@link acquisitionSessionFilter} has already dropped
     * self-referral sessions by the time this expression runs, so no branch for
     * them is needed here.
     */
    private sessionSourceExpr(): string {
        return sourceBucketExpr('entry_referer', 'entry_utm_source', 'entry_source_app');
    }

    /**
     * Restrict sessionized rows to those that represent an actual *arrival*.
     *
     * A session whose first hit carries this site as its referrer is a visitor
     * resuming after the 30-minute gap — an idle tab clicked again, a refresh
     * hours later. GA4 would start a new session and report it as `direct`,
     * and at consumer scale that noise averages out. It does not here: on a
     * 30-day window 235 of 767 sessions were such continuations, produced by
     * nine visitors, which is enough for a couple of idle dashboard tabs to
     * outvote every genuinely-referred visitor in both acquisition panels.
     *
     * So the acquisition surfaces drop them: a resumed tab arrived from
     * nowhere, so it has no source to attribute and no page anyone landed on.
     * The sessions stay real everywhere a session count is legitimately a
     * session count — engagement, duration, bounce.
     *
     * **This depends on the beacon reporting a per-navigation referrer.**
     * `document.referrer` is fixed at Document creation and survives both
     * `pushState` and a reload, so a raw `document.referrer` would report the
     * tab's *original* external source on every hit and a resumed session would
     * escape this filter entirely — re-credited to that source instead of
     * recognised as a continuation. `resolveNavigationReferrer` in
     * `frontend/modules/user/lib/pageBeacon.ts` is what makes an intra-tab
     * continuation a self-referral; changing it silently breaks this filter.
     * Rows written before that fix still carry the original referrer, so the
     * panels stay somewhat inflated until those rows age out of the window.
     *
     * @param siteHost - This deployment's hostname, or null when unresolvable;
     *   with null nothing is excluded, so the panels degrade to GA4's
     *   behaviour rather than silently dropping real arrivals.
     * @returns A parenthesised boolean predicate ready to compose into a WHERE
     *   with `AND`, or empty when inapplicable.
     */
    private acquisitionSessionFilter(siteHost: string | null): string {
        if (!siteHost) {
            return '';
        }
        // The NULL/'' branch is load-bearing, not defensive: a direct arrival
        // has a NULL entry_referer, `domain(NULL)` is NULL, and `NULL NOT IN
        // (...)` is NULL — which SQL treats as false. Without the explicit
        // branch this filter would silently delete every direct session, the
        // largest bucket on the panel. The wrapping parens matter for the same
        // class of reason: composed after another condition with AND, the bare
        // ORs would otherwise re-associate and admit rows the caller excluded.
        return `(entry_referer IS NULL OR entry_referer = ''
                OR domain(entry_referer) NOT IN ({siteHost:String}, concat('www.', {siteHost:String})))`;
    }

    /**
     * Resolve this deployment's hostname for self-referral collapsing.
     *
     * Prefers the runtime `siteUrl` in MongoDB (operator-editable at
     * `/system`, and the authority for the universal Docker image) and falls
     * back to the `SITE_URL` env seed. Returns null rather than throwing: a
     * missing host degrades the source split, it must never fail the panel.
     *
     * @returns The bare hostname (no `www.`), or null when unresolvable.
     */
    private async resolveSiteHost(): Promise<string | null> {
        try {
            const siteUrl = await SystemConfigService.getInstance().getSiteUrl() || env.SITE_URL;
            if (!siteUrl) {
                return null;
            }
            return new URL(siteUrl).hostname.replace(/^www\./, '');
        } catch {
            return null;
        }
    }

    /**
     * Distinct analytics visitors (tids) per calendar day over the window.
     *
     * @param range - Inclusive date window.
     * @param excludeBots - Restrict to human-classified rows (NULL kept).
     * @returns One point per day with the distinct-visitor count, oldest first.
     */
    async getDailyVisitors(range: IAnalyticsDateRange, excludeBots = false): Promise<IDailyVisitorPoint[]> {
        if (!this.clickhouse) return [];
        const { clause, params } = this.rangeParams(range);
        const botFilter = excludeBots ? ` AND ${HUMAN_ROWS_FILTER}` : '';
        const sql = `
            SELECT toDate(timestamp) AS day, uniqExactIf(candidate_uid, event_type = 'page') AS visitors
            FROM ${TABLE_NAME}
            WHERE ${clause}${botFilter}
            GROUP BY day
            ORDER BY day ASC
        `;
        try {
            const rows = await this.clickhouse.query<{ day: string; visitors: string | number }>(sql, params);
            return rows.map(r => ({ day: String(r.day), visitors: Number(r.visitors) }));
        } catch (error) {
            this.logger.warn({ error }, 'Failed to read daily visitors');
            return [];
        }
    }

    /**
     * Referrer-domain breakdown. Null/empty referers collapse to `'direct'`.
     * Distinct visitors lead; raw event counts ride along.
     *
     * **Session-scoped, not first-touch.** One derived session that *starts*
     * in the window contributes one entry, attributed to the referrer on its
     * first `page` hit — so a visitor who returns three times in the window
     * appears under each of the three things that brought them back. A
     * `bootstrap`-only read would count arrivals and so describe only people whose
     * first-ever touch fell inside the window. `count` is therefore a session
     * count, not an event count.
     *
     * Attributing from `page` rows is what makes this possible. A continuation
     * hit reports the previous in-tab URL as its referrer (see
     * {@link acquisitionSessionFilter} for why the beacon must do this), so a
     * session beginning on such a hit is a resumption and
     * {@link acquisitionSessionFilter} drops it rather than counting it as a
     * second arrival from the tab's original source.
     *
     * @param range - Inclusive date window.
     * @param excludeBots - Restrict to human-classified rows (NULL kept).
     * @returns Source-domain buckets, by visitors descending.
     */
    async getTrafficSources(range: IAnalyticsDateRange, excludeBots = false): Promise<ITrafficSourceBucket[]> {
        if (!this.clickhouse) return [];
        const botFilter = excludeBots ? ` AND ${HUMAN_ROWS_FILTER}` : '';
        const sessionWindow = this.sessionRangeParams(range, botFilter);
        const siteHost = await this.resolveSiteHost();
        const acquisitionOnly = this.acquisitionSessionFilter(siteHost);
        const params = { ...sessionWindow.params, ...(siteHost ? { siteHost } : {}) };
        // `medium` and `app` are read only from sessions with no referrer,
        // which are the ones a bucket named by `utm_source` or by a source
        // app is made of. `medium` lets a tagged bucket such as `telegram`
        // (medium `social`) classify as social rather than referral, and
        // `app` lets a bucket named by an in-app browser (`douyin`) classify
        // as social, while a referrer bucket such as google.com keeps its
        // domain-only classification.
        const sql = `
            SELECT
                ${this.sessionSourceExpr()} AS source,
                uniqExact(candidate_uid) AS visitors,
                count() AS count,
                anyIf(entry_utm_medium, entry_referer IS NULL OR entry_referer = '') AS medium,
                anyIf(entry_source_app, entry_referer IS NULL OR entry_referer = '') AS app
            FROM (${this.derivedSessionsSql(sessionWindow.where, sessionWindow.having)})
            ${acquisitionOnly ? `WHERE ${acquisitionOnly}` : ''}
            GROUP BY source
            ORDER BY visitors DESC, count DESC
        `;
        try {
            const rows = await this.clickhouse.query<{
                source: string; visitors: string | number; count: string | number; medium: string | null; app: string | null;
            }>(sql, params);
            return rows.map(r => ({
                source: r.source,
                visitors: Number(r.visitors),
                count: Number(r.count),
                // Campaign Performance stays bootstrap-attributed and remains
                // the surface that sees paid tagging; see sourceBucketChannel.
                channel: sourceBucketChannel(r.source, r.medium, r.app)
            }));
        } catch (error) {
            this.logger.warn({ error }, 'Failed to read traffic sources');
            return [];
        }
    }

    /**
     * Top landing paths. Distinct visitors lead; raw event counts ride along.
     *
     * **Session-scoped, not first-touch.** "Landing" is the first `page` hit
     * of each derived session that starts in the window, so a returning
     * visitor's re-entry page counts too — the superseded `bootstrap`-only
     * read could only show where people landed on their first-ever visit.
     * `count` is a session count.
     *
     * Sessionizing is what keeps this a landing-page table rather than a
     * most-viewed-pages table: only the entry hit of each session is grouped,
     * never every navigation within it.
     *
     * @param range - Inclusive date window.
     * @param limit - Max rows.
     * @param excludeBots - Restrict to human-classified rows (NULL kept).
     * @returns Path buckets, by visitors descending.
     */
    async getTopLandingPages(range: IAnalyticsDateRange, limit = 20, excludeBots = false): Promise<ILandingPageBucket[]> {
        if (!this.clickhouse) return [];
        const botFilter = excludeBots ? ` AND ${HUMAN_ROWS_FILTER}` : '';
        const sessionWindow = this.sessionRangeParams(range, botFilter);
        const siteHost = await this.resolveSiteHost();
        const acquisitionOnly = this.acquisitionSessionFilter(siteHost);
        const sql = `
            SELECT entry_path AS path, uniqExact(candidate_uid) AS visitors, count() AS count
            FROM (${this.derivedSessionsSql(sessionWindow.where, sessionWindow.having)})
            WHERE entry_path != ''${acquisitionOnly ? ` AND ${acquisitionOnly}` : ''}
            GROUP BY path
            ORDER BY visitors DESC, count DESC
            LIMIT {limit:UInt32}
        `;
        try {
            const rows = await this.clickhouse.query<{ path: string; visitors: string | number; count: string | number }>(
                sql,
                { ...sessionWindow.params, ...(siteHost ? { siteHost } : {}), limit }
            );
            return rows.map(r => ({ path: r.path, visitors: Number(r.visitors), count: Number(r.count) }));
        } catch (error) {
            this.logger.warn({ error }, 'Failed to read top landing pages');
            return [];
        }
    }

    /**
     * Most-viewed paths over a window, counting every pageview rather than
     * only the first page of each session.
     *
     * {@link getTopLandingPages} answers "where did sessions start", which
     * hides every page a visitor reached by clicking through. Questions such as
     * "how are the Chinese pages doing" need the pages people actually read, so
     * this groups every `page` row by path. A visitor here follows the Metrics
     * Contract: a distinct tid with a `page` event, which every row in this
     * read is. The optional prefix narrows the read to one section of the site,
     * such as `/zh` or `/blog/`, and is bound as a parameter.
     *
     * The totals are computed over every matching path in a second query over
     * the same rows, so a prefix spanning more paths than `limit` still
     * reports one complete figure instead of the sum of whichever rows fit.
     *
     * @param range - Inclusive date window, optionally scoped to one country.
     * @param limit - Most path rows to return; the totals are not capped.
     * @param excludeBots - Restrict to human-classified rows (NULL kept).
     * @param pathPrefix - Keep only paths starting with this text, or every path when omitted.
     * @returns Path rows by visitors descending (`count` is pageviews) and totals over all matches.
     */
    async getTopPages(
        range: IAnalyticsDateRange,
        limit = 20,
        excludeBots = false,
        pathPrefix?: string
    ): Promise<IPageViewBreakdown> {
        let result: IPageViewBreakdown = { buckets: [], totals: { visitors: 0, pageviews: 0, paths: 0 } };
        if (this.clickhouse) {
            const { clause, params } = this.rangeParams(range);
            const botFilter = excludeBots ? ` AND ${HUMAN_ROWS_FILTER}` : '';
            const prefixFilter = pathPrefix ? ' AND startsWith(path, {pathPrefix:String})' : '';
            const where = `${clause}${botFilter}${prefixFilter} AND event_type = 'page'`;
            const queryParams = { ...params, ...(pathPrefix ? { pathPrefix } : {}), limit };
            const rowsSql = `
                SELECT path, uniqExact(candidate_uid) AS visitors, count() AS count
                FROM ${TABLE_NAME}
                WHERE ${where}
                GROUP BY path
                ORDER BY visitors DESC, count DESC
                LIMIT {limit:UInt32}
            `;
            const totalsSql = `
                SELECT uniqExact(candidate_uid) AS visitors, count() AS pageviews, uniqExact(path) AS paths
                FROM ${TABLE_NAME}
                WHERE ${where}
            `;
            try {
                const [rows, totals] = await Promise.all([
                    this.clickhouse.query<{ path: string; visitors: string | number; count: string | number }>(rowsSql, queryParams),
                    this.clickhouse.query<{ visitors: string | number; pageviews: string | number; paths: string | number }>(totalsSql, queryParams)
                ]);
                const total = totals[0];
                result = {
                    buckets: rows.map(r => ({ path: r.path, visitors: Number(r.visitors), count: Number(r.count) })),
                    totals: {
                        visitors: Number(total?.visitors ?? 0),
                        pageviews: Number(total?.pageviews ?? 0),
                        paths: Number(total?.paths ?? 0)
                    }
                };
            } catch (error) {
                this.logger.warn({ error }, 'Failed to read top pages');
            }
        }
        return result;
    }

    /**
     * Where the visits that viewed one page went next, and which goals they
     * reached afterwards.
     *
     * The landing-page read says where visits start and the pages read says
     * what was viewed, but neither says what people did after a page, which is
     * the question an operator asks about a page that draws traffic. This read
     * follows the visits that viewed `path` and reports the next different page
     * each one went to, every page reached later, how many viewed no other page,
     * and the goals reached from that point on.
     *
     * Visits come from {@link derivedSessionsSql} with the hit sequence
     * projected and are scoped by {@link sessionRangeParams}, so a visit here is
     * the same visit the session figures count: attributed to the window it
     * started in, with the ignore list, country scope, and bot filter applied.
     * Scope `entry` keeps visits whose first page was `path` and drops visits
     * resumed after the idle gap through {@link acquisitionSessionFilter}, so
     * its visit count matches the landing-page figure for the same page. Scope
     * `any` keeps every visit that viewed `path`, measured from its first view.
     *
     * Repeat views of `path`, such as a reload, are removed from what follows
     * it, so a visit that only reloaded the page counts as an exit rather than
     * as moving on to the same page.
     *
     * A goal belongs to a followed visit when the same browser reached it at or
     * after the first view of `path` and less than one session gap after the
     * visit's last page, measured the way {@link derivedSessionsSql} splits
     * visits, so one goal is never credited to two visits. The goal scan
     * goes through {@link rangeParams}, so the ignore list and bot filter apply
     * to goal rows too.
     *
     * The four figures are separate queries over the same visit subquery, run
     * together. If any of them fails the read logs and returns the empty
     * result, rather than a mix of real and missing figures.
     *
     * @param range - Inclusive window, optionally narrowed to one country.
     * @param path - The page to follow, already normalized by `normalizePageFlowPath`.
     * @param scope - Follow visits that started on the page, or every visit that viewed it.
     * @param excludeBots - Restrict page rows and goal rows to humans (NULL kept).
     * @param limit - Most rows in each of the next, reached, and goal lists.
     * @returns The page flow, or an empty one without ClickHouse or on failure.
     */
    async getPageFlow(
        range: IAnalyticsDateRange,
        path: string,
        scope: PageFlowScope,
        excludeBots = false,
        limit = 20
    ): Promise<IPageFlow> {
        let flow: IPageFlow = { path, scope, sessions: 0, visitors: 0, exits: 0, next: [], reached: [], goals: [] };
        const clickhouse = this.clickhouse;
        if (clickhouse) {
            const botFilter = excludeBots ? ` AND ${HUMAN_ROWS_FILTER}` : '';
            const sessionWindow = this.sessionRangeParams(range, botFilter);
            const goalScope = this.rangeParams(range);
            const siteHost = scope === 'entry' ? await this.resolveSiteHost() : null;
            const arrival = this.acquisitionSessionFilter(siteHost);
            // `anchor` is the first view of the page within the visit; ClickHouse
            // lets WHERE read the SELECT aliases, so both scopes filter on them.
            const scopeFilter = scope === 'entry'
                ? `entry_path = {flowPath:String}${arrival ? ` AND ${arrival}` : ''}`
                : 'anchor > 0';
            const flowSql = `
                SELECT
                    candidate_uid,
                    session_seq,
                    session_end,
                    arrayMap(hit -> tupleElement(hit, 2), hit_sequence) AS visited,
                    indexOf(visited, {flowPath:String}) AS anchor,
                    tupleElement(hit_sequence[anchor], 1) AS anchor_at,
                    arrayFilter(page -> page != {flowPath:String}, arraySlice(visited, anchor + 1)) AS onward
                FROM (${this.derivedSessionsSql(sessionWindow.where, sessionWindow.having, { includeHitSequence: true })})
                WHERE ${scopeFilter}
            `;
            const flowParams = { ...sessionWindow.params, ...(siteHost ? { siteHost } : {}), flowPath: path };
            const listParams = { ...flowParams, flowLimit: limit };
            const summarySql = `
                SELECT count() AS sessions, uniqExact(candidate_uid) AS visitors, countIf(empty(onward)) AS exits
                FROM (${flowSql})
            `;
            const nextSql = `
                SELECT onward[1] AS step_path, count() AS sessions, uniqExact(candidate_uid) AS visitors
                FROM (${flowSql})
                WHERE notEmpty(onward)
                GROUP BY step_path
                ORDER BY sessions DESC, visitors DESC, step_path ASC
                LIMIT {flowLimit:UInt32}
            `;
            // arrayDistinct first, so a visit that went back and forth counts
            // once per page rather than once per view.
            const reachedSql = `
                SELECT step_path, count() AS sessions, uniqExact(candidate_uid) AS visitors
                FROM (${flowSql})
                ARRAY JOIN arrayDistinct(onward) AS step_path
                GROUP BY step_path
                ORDER BY sessions DESC, visitors DESC, step_path ASC
                LIMIT {flowLimit:UInt32}
            `;
            // The gap test uses dateDiff because the session split does. dateDiff
            // counts whole-second boundaries, while `session_end + INTERVAL`
            // is exact, so with exact arithmetic a hit at 12:00:00.900 and one
            // at 12:30:00.100 begin separate visits yet a goal at 12:30:00.200
            // falls inside both visits' windows and is credited twice. Measured
            // the split's way, a goal belongs to a visit only when it would have
            // continued that visit had it been a page view, so two visits can
            // never both claim it.
            const goalsSql = `
                SELECT
                    g.goal_name AS goal_name,
                    count() AS events,
                    uniqExact(tuple(f.candidate_uid, f.session_seq)) AS sessions,
                    uniqExact(f.candidate_uid) AS visitors
                FROM (
                    SELECT candidate_uid AS goal_uid, timestamp AS goal_at, goal AS goal_name
                    FROM ${TRAFFIC_GOAL_EVENTS_TABLE_NAME}
                    WHERE ${goalScope.clause} AND candidate_uid != toUUID({noTid:String})${botFilter}
                ) AS g
                INNER JOIN (${flowSql}) AS f ON g.goal_uid = f.candidate_uid
                WHERE g.goal_at >= f.anchor_at AND dateDiff('second', f.session_end, g.goal_at) < ${SESSION_GAP_SECONDS}
                GROUP BY goal_name
                ORDER BY events DESC, goal_name ASC
                LIMIT {flowLimit:UInt32}
            `;
            /** Count columns arrive as strings or numbers depending on width; the steps need numbers. */
            const toStep = (r: IPageFlowStepRow): IPageFlowStep => ({
                path: r.step_path,
                sessions: Number(r.sessions),
                visitors: Number(r.visitors)
            });
            try {
                const [summaryRows, nextRows, reachedRows, goalRows] = await Promise.all([
                    clickhouse.query<{ sessions: string | number; visitors: string | number; exits: string | number }>(summarySql, flowParams),
                    clickhouse.query<IPageFlowStepRow>(nextSql, listParams),
                    clickhouse.query<IPageFlowStepRow>(reachedSql, listParams),
                    clickhouse.query<{ goal_name: string; events: string | number; sessions: string | number; visitors: string | number }>(
                        goalsSql,
                        { ...listParams, ...goalScope.params, noTid: NO_TID }
                    )
                ]);
                const summary = summaryRows[0];
                flow = {
                    path,
                    scope,
                    sessions: Number(summary?.sessions ?? 0),
                    visitors: Number(summary?.visitors ?? 0),
                    exits: Number(summary?.exits ?? 0),
                    next: nextRows.map(toStep),
                    reached: reachedRows.map(toStep),
                    goals: goalRows.map(r => ({
                        goal: r.goal_name,
                        events: Number(r.events),
                        sessions: Number(r.sessions),
                        visitors: Number(r.visitors)
                    }))
                };
            } catch (error) {
                this.logger.warn({ error, path, scope }, 'Failed to read page flow');
            }
        }
        return flow;
    }

    /**
     * Geographic distribution (ISO-3166 alpha-2). Null country excluded.
     * Distinct visitors lead; raw event counts ride along.
     *
     * Scoped to `page` rows so the panel only surfaces countries that produced
     * a real visitor (a client that ran JavaScript). Without the restriction,
     * grouping runs over `bootstrap` first-touches too — cookieless bots,
     * crawlers, unfurlers, and probes that carry an IP-derived country but
     * never emit a `page` event — so a bot-only country forms a group whose
     * `uniqExactIf(candidate_uid, event_type = 'page')` visitor measure is 0,
     * cluttering the visitor-sorted table with 0-visitor rows. Every `page`
     * row carries a country ({@link buildTrafficEvent} sets it identically for
     * both event types), so the restriction loses no real visitor.
     *
     * @param range - Inclusive date window.
     * @param limit - Max rows.
     * @param excludeBots - Restrict to human-classified rows (NULL kept).
     * @returns Country buckets, by visitors descending.
     */
    async getGeoDistribution(range: IAnalyticsDateRange, limit = 30, excludeBots = false): Promise<IGeoBucket[]> {
        if (!this.clickhouse) return [];
        const { clause, params } = this.rangeParams(range);
        const botFilter = excludeBots ? ` AND ${HUMAN_ROWS_FILTER}` : '';
        const sql = `
            SELECT country, uniqExactIf(candidate_uid, event_type = 'page') AS visitors, count() AS count
            FROM ${TABLE_NAME}
            WHERE ${clause}${botFilter} AND country IS NOT NULL AND event_type = 'page'
            GROUP BY country
            ORDER BY visitors DESC, count DESC
            LIMIT {limit:UInt32}
        `;
        try {
            const rows = await this.clickhouse.query<{ country: string | null; visitors: string | number; count: string | number }>(sql, { ...params, limit });
            return rows.map(r => ({ country: r.country, visitors: Number(r.visitors), count: Number(r.count) }));
        } catch (error) {
            this.logger.warn({ error }, 'Failed to read geo distribution');
            return [];
        }
    }

    /**
     * Device-category breakdown. Distinct visitors lead; raw event counts
     * ride along.
     *
     * Scoped to `page` rows for the same reason as {@link getGeoDistribution}:
     * grouping over `bootstrap` first-touches surfaces device categories that
     * exist only for cookieless bots (which still carry a UA-derived device but
     * never run JavaScript), producing 0-visitor rows in this visitor-sorted
     * panel. Every `page` row carries a device, so the restriction loses no
     * real visitor.
     *
     * @param range - Inclusive date window.
     * @param excludeBots - Restrict to human-classified rows (NULL kept).
     * @returns Device buckets, by visitors descending.
     */
    async getDeviceBreakdown(range: IAnalyticsDateRange, excludeBots = false): Promise<IDeviceBucket[]> {
        if (!this.clickhouse) return [];
        const { clause, params } = this.rangeParams(range);
        const botFilter = excludeBots ? ` AND ${HUMAN_ROWS_FILTER}` : '';
        const sql = `
            SELECT device, uniqExactIf(candidate_uid, event_type = 'page') AS visitors, count() AS count
            FROM ${TABLE_NAME}
            WHERE ${clause}${botFilter} AND event_type = 'page'
            GROUP BY device
            ORDER BY visitors DESC, count DESC
        `;
        try {
            const rows = await this.clickhouse.query<{ device: string; visitors: string | number; count: string | number }>(sql, params);
            return rows.map(r => ({ device: r.device, visitors: Number(r.visitors), count: Number(r.count) }));
        } catch (error) {
            this.logger.warn({ error }, 'Failed to read device breakdown');
            return [];
        }
    }

    /**
     * New-vs-returning visitors per day. Only page-event days count (a visitor
     * is a tid that ran JS), so bootstrap-only bot noise never appears here. A
     * tid is "new" on the day its global first *page* event (across the full
     * table) falls, "returning" otherwise. That full-table first-page day is
     * computed in a subquery and joined to in-window day activity.
     *
     * @param range - Inclusive date window.
     * @param excludeBots - Restrict to human-classified rows (NULL kept).
     * @returns Per-day new/returning split, oldest first.
     */
    async getRetention(range: IAnalyticsDateRange, excludeBots = false): Promise<IRetentionPoint[]> {
        if (!this.clickhouse) return [];
        const { clause, params } = this.rangeParams(range);
        const botFilter = excludeBots ? ` AND ${HUMAN_ROWS_FILTER}` : '';
        const sql = `
            SELECT
                d.day AS day,
                countIf(f.first_day = d.day) AS newVisitors,
                countIf(f.first_day < d.day) AS returningVisitors
            FROM (
                SELECT candidate_uid, toDate(timestamp) AS day
                FROM ${TABLE_NAME}
                WHERE ${clause}${botFilter} AND event_type = 'page'
                GROUP BY candidate_uid, day
            ) AS d
            INNER JOIN (
                SELECT candidate_uid, min(toDate(timestamp)) AS first_day
                FROM ${TABLE_NAME}
                WHERE candidate_uid IN (
                    SELECT DISTINCT candidate_uid
                    FROM ${TABLE_NAME}
                    WHERE ${clause}${botFilter} AND event_type = 'page'
                )${botFilter} AND event_type = 'page'
                GROUP BY candidate_uid
            ) AS f USING (candidate_uid)
            GROUP BY day
            ORDER BY day ASC
        `;
        try {
            const rows = await this.clickhouse.query<{ day: string; newVisitors: string | number; returningVisitors: string | number }>(sql, params);
            return rows.map(r => ({ day: String(r.day), newVisitors: Number(r.newVisitors), returningVisitors: Number(r.returningVisitors) }));
        } catch (error) {
            this.logger.warn({ error }, 'Failed to read retention');
            return [];
        }
    }

    /**
     * Binary conversion funnel over the window: distinct visitors (tids) vs.
     * tids that ever carried a non-null `user_id`.
     *
     * `converted` alone conflates a returning account holder logging back in
     * with a genuinely acquired account. The acquisition stage is composed by
     * the controller: {@link getActiveAccountIds} → identity `createdAt`
     * filter → {@link countTidsForUsers}. Account creation dates live in
     * MongoDB, not here — ClickHouse only knows login events.
     *
     * @param range - Inclusive date window.
     * @param excludeBots - Restrict to human-classified rows (NULL kept).
     * @returns Distinct/converted counts and the derived rate.
     */
    async getBinaryConversionFunnel(range: IAnalyticsDateRange, excludeBots = false): Promise<IBinaryConversionFunnel> {
        const empty: IBinaryConversionFunnel = { distinctVisitors: 0, converted: 0, conversionRate: 0 };
        if (!this.clickhouse) return empty;
        const { clause, params } = this.rangeParams(range);
        const botFilter = excludeBots ? ` AND ${HUMAN_ROWS_FILTER}` : '';
        const sql = `
            SELECT
                uniqExactIf(candidate_uid, event_type = 'page') AS distinctVisitors,
                uniqExactIf(candidate_uid, user_id IS NOT NULL AND ${this.pageVisitorMembership(clause, botFilter)}) AS converted
            FROM ${TABLE_NAME}
            WHERE ${clause}${botFilter}
        `;
        try {
            const rows = await this.clickhouse.query<{ distinctVisitors: string | number; converted: string | number }>(sql, params);
            const row = rows[0];
            if (!row) return empty;
            const distinctVisitors = Number(row.distinctVisitors);
            const converted = Number(row.converted);
            return {
                distinctVisitors,
                converted,
                conversionRate: distinctVisitors > 0 ? converted / distinctVisitors : 0
            };
        } catch (error) {
            this.logger.warn({ error }, 'Failed to read conversion funnel');
            return empty;
        }
    }

    /**
     * Distinct Better Auth account ids that appeared logged-in on any row in
     * the window. First leg of the acquisition-stage composition: the
     * controller filters these ids by account `createdAt` (identity module
     * ground truth) and hands the survivors to {@link countTidsForUsers}.
     *
     * @param range - Inclusive date window.
     * @param excludeBots - Restrict to human-classified rows (NULL kept),
     *   mirroring the funnel's `converted` so the composed stage nests.
     * @returns Opaque BA user-id hex strings, empty when ClickHouse is off.
     */
    async getActiveAccountIds(range: IAnalyticsDateRange, excludeBots = false): Promise<string[]> {
        if (!this.clickhouse) return [];
        const { clause, params } = this.rangeParams(range);
        const botFilter = excludeBots ? ` AND ${HUMAN_ROWS_FILTER}` : '';
        const sql = `
            SELECT DISTINCT user_id
            FROM ${TABLE_NAME}
            WHERE ${clause}${botFilter} AND user_id IS NOT NULL AND ${this.pageVisitorMembership(clause, botFilter)}
        `;
        try {
            const rows = await this.clickhouse.query<{ user_id: string }>(sql, params);
            return rows.map(r => r.user_id);
        } catch (error) {
            this.logger.warn({ error }, 'Failed to read active account ids');
            return [];
        }
    }

    /**
     * Distinct visitors (tids) in the window attributed to any of the given
     * accounts. One query across the whole id set so a tid shared by two
     * accounts is not double-counted — summing per-account uniques would be.
     *
     * @param range - Inclusive date window.
     * @param userIds - Opaque BA user-id hex strings (typically the
     *   created-in-window survivors of {@link getActiveAccountIds}).
     * @param excludeBots - Restrict to human-classified rows (NULL kept).
     * @returns Distinct tid count; 0 for an empty id set or no ClickHouse.
     */
    async countTidsForUsers(range: IAnalyticsDateRange, userIds: string[], excludeBots = false): Promise<number> {
        if (!this.clickhouse || userIds.length === 0) return 0;
        const { clause, params } = this.rangeParams(range);
        const botFilter = excludeBots ? ` AND ${HUMAN_ROWS_FILTER}` : '';
        const sql = `
            SELECT uniqExactIf(candidate_uid, event_type = 'page') AS tids
            FROM ${TABLE_NAME}
            WHERE ${clause}${botFilter} AND user_id IN ({userIds:Array(String)})
        `;
        try {
            const rows = await this.clickhouse.query<{ tids: string | number }>(sql, { ...params, userIds });
            return Number(rows[0]?.tids ?? 0);
        } catch (error) {
            this.logger.warn({ error }, 'Failed to count tids for users');
            return 0;
        }
    }

    /**
     * UTM-campaign performance joined to the binary conversion.
     *
     * First-touch attributed, and now the *only* read that still is: the
     * sources and landing-pages reads moved to session scope, so this is
     * deliberately the odd one out rather than a leftover. Ad click-IDs and UTM
     * tags are recorded only at first touch, so a campaign's visitors can only
     * be the tids whose `bootstrap` row carried it — session-scoping this read
     * would attribute a returning visitor's session to no campaign at all.
     * Conversion still reads the cohort's full
     * in-window clickstream (the login usually happens on a later `page`
     * row, never on the first touch), via the IN-subquery of logged-in tids.
     *
     * A row is any first touch carrying a UTM source, medium, or campaign,
     * not only a campaign. AI assistants tag their links with a source alone
     * (`utm_source=chatgpt.com`), so those visits read campaign `(none)`
     * rather than being left out.
     *
     * @param range - Inclusive date window.
     * @param limit - Max campaigns.
     * @param excludeBots - Restrict to human-classified rows (NULL kept).
     * @returns Per-campaign visitors, conversions, and rate, by visitors desc.
     */
    async getCampaignPerformance(range: IAnalyticsDateRange, limit = 20, excludeBots = false): Promise<ICampaignPerformanceBucket[]> {
        if (!this.clickhouse) return [];
        const { clause, params } = this.rangeParams(range);
        const botFilter = excludeBots ? ` AND ${HUMAN_ROWS_FILTER}` : '';
        const sql = `
            SELECT
                coalesce(utm_campaign, '(none)') AS campaign,
                coalesce(utm_source, '(none)') AS source,
                coalesce(utm_medium, '(none)') AS medium,
                uniqExact(candidate_uid) AS visitors,
                uniqExactIf(candidate_uid, candidate_uid IN (
                    SELECT DISTINCT candidate_uid FROM ${TABLE_NAME}
                    WHERE ${clause}${botFilter} AND user_id IS NOT NULL
                )) AS conversions
            FROM ${TABLE_NAME}
            WHERE ${clause}${botFilter} AND event_type = 'bootstrap' AND ${utmTaggedPredicate('')} AND ${this.pageVisitorMembership(clause, botFilter)}
            GROUP BY campaign, source, medium
            ORDER BY visitors DESC
            LIMIT {limit:UInt32}
        `;
        try {
            const rows = await this.clickhouse.query<{
                campaign: string; source: string; medium: string;
                visitors: string | number; conversions: string | number;
            }>(sql, { ...params, limit });
            return rows.map(r => {
                const visitors = Number(r.visitors);
                const conversions = Number(r.conversions);
                return {
                    campaign: r.campaign,
                    source: r.source,
                    medium: r.medium,
                    visitors,
                    conversions,
                    conversionRate: visitors > 0 ? conversions / visitors : 0
                };
            });
        } catch (error) {
            this.logger.warn({ error }, 'Failed to read campaign performance');
            return [];
        }
    }

    /**
     * Engagement metrics over derived sessions (see
     * {@link derivedSessionsSql}): session count, average session duration,
     * pages per session, and bounce rate (single-page sessions / sessions).
     *
     * @param range - Inclusive date window.
     * @param excludeBots - Restrict to human-classified rows (NULL kept).
     * @returns Aggregate engagement metrics.
     */
    async getEngagementMetrics(range: IAnalyticsDateRange, excludeBots = false): Promise<IEngagementMetrics> {
        const empty: IEngagementMetrics = { sessions: 0, avgDurationMs: 0, pagesPerSession: 0, bounceRate: 0 };
        if (!this.clickhouse) return empty;
        const botFilter = excludeBots ? ` AND ${HUMAN_ROWS_FILTER}` : '';
        const { where, having, params } = this.sessionRangeParams(range, botFilter);
        const sql = `
            SELECT
                count() AS sessions,
                sum(page_count) AS pageEvents,
                avg(duration_s) AS avgDurationS,
                countIf(page_count = 1) AS bounces
            FROM (${this.derivedSessionsSql(where, having)})
        `;
        try {
            const rows = await this.clickhouse.query<{
                sessions: string | number; pageEvents: string | number;
                avgDurationS: string | number | null; bounces: string | number;
            }>(sql, params);
            const row = rows[0];
            if (!row) return empty;
            const sessions = Number(row.sessions);
            const pageEvents = Number(row.pageEvents);
            const bounces = Number(row.bounces);
            return {
                sessions,
                avgDurationMs: Math.round(Number(row.avgDurationS ?? 0) * 1000),
                pagesPerSession: sessions > 0 ? pageEvents / sessions : 0,
                bounceRate: sessions > 0 ? bounces / sessions : 0
            };
        } catch (error) {
            this.logger.warn({ error }, 'Failed to read engagement metrics');
            return empty;
        }
    }

    /**
     * The unified dashboard headline: KPIs for the window and the
     * equal-length window before it (for period-over-period deltas), plus a
     * zero-filled visitors/pageviews time series.
     *
     * Buckets are hourly when the window is ≤ 48 hours — a "24 Hours" view
     * bucketed by day is one bar and carries no information — and daily
     * otherwise. Days/hours with no rows are emitted as explicit zeros so
     * gaps read as "no traffic", not as missing chart segments.
     *
     * @param range - Inclusive date window.
     * @param excludeBots - Restrict to human-classified rows (NULL kept).
     * @returns Granularity, current/previous KPIs, and the bucket series.
     */
    async getOverviewTrend(range: IAnalyticsDateRange, excludeBots = false): Promise<IOverviewTrend> {
        const emptyKpis = (): IOverviewKpis => ({ visitors: 0, humanVisitors: 0, botVisitors: 0, pageviews: 0, sessions: 0, avgDurationMs: 0, bounceRate: 0 });
        if (!this.clickhouse) {
            return { granularity: 'day', current: emptyKpis(), previous: emptyKpis(), series: [] };
        }

        const HOUR_MS = 60 * 60 * 1000;
        const until = range.until ?? new Date();
        // Guard against degenerate/inverted ranges so the previous window
        // stays finite.
        const windowMs = Math.max(until.getTime() - range.since.getTime(), HOUR_MS);
        const granularity = resolveTrendGranularity(range.since, until);

        // Both windows carry the caller's country so the period-over-period
        // delta compares like with like.
        const currentRange: IAnalyticsDateRange = { since: range.since, until, country: range.country };
        const previousRange: IAnalyticsDateRange = {
            since: new Date(range.since.getTime() - windowMs),
            until: range.since,
            country: range.country
        };

        const botFilter = excludeBots ? ` AND ${HUMAN_ROWS_FILTER}` : '';

        /**
         * Build and run the KPI aggregate for one window. Session-derived
         * KPIs (sessions, duration, bounce rate) come from the derived
         * session model — bounce = single-page session.
         *
         * @param r - The window to aggregate.
         * @returns The window's headline KPIs.
         */
        const fetchKpis = async (r: IAnalyticsDateRange): Promise<IOverviewKpis> => {
            const { clause, params } = this.rangeParams(r);
            // The human/bot split rides along regardless of the bot filter:
            // with bots excluded the split is trivially (visitors, 0), and
            // with bots included the UI renders the split so the headline
            // "visitors" number cannot be mistaken for a people count.
            const sql = `
                SELECT
                    uniqExactIf(candidate_uid, event_type = 'page') AS visitors,
                    uniqExactIf(candidate_uid, event_type = 'page' AND ${HUMAN_ROWS_FILTER}) AS humanVisitors,
                    uniqExactIf(candidate_uid, event_type = 'page' AND bot_class IS NOT NULL AND bot_class != 'human') AS botVisitors,
                    countIf(event_type = 'page') AS pageviews
                FROM ${TABLE_NAME}
                WHERE ${clause}${botFilter}
            `;
            const sessionWindow = this.sessionRangeParams(r, botFilter);
            const sessionsSql = `
                SELECT
                    count() AS sessions,
                    avg(duration_s) AS avgDurationS,
                    countIf(page_count = 1) AS bounces
                FROM (${this.derivedSessionsSql(sessionWindow.where, sessionWindow.having)})
            `;
            const [rows, sessionRows] = await Promise.all([
                this.clickhouse!.query<{
                    visitors: string | number; humanVisitors: string | number;
                    botVisitors: string | number; pageviews: string | number;
                }>(sql, params),
                this.clickhouse!.query<{
                    sessions: string | number; avgDurationS: string | number | null; bounces: string | number;
                }>(sessionsSql, sessionWindow.params)
            ]);
            const row = rows[0];
            if (!row) return emptyKpis();
            const sessionRow = sessionRows[0];
            const sessions = Number(sessionRow?.sessions ?? 0);
            const bounces = Number(sessionRow?.bounces ?? 0);
            return {
                visitors: Number(row.visitors),
                humanVisitors: Number(row.humanVisitors),
                botVisitors: Number(row.botVisitors),
                pageviews: Number(row.pageviews),
                sessions,
                avgDurationMs: Math.round(Number(sessionRow?.avgDurationS ?? 0) * 1000),
                bounceRate: sessions > 0 ? bounces / sessions : 0
            };
        };

        const bucketExpr = trendBucketSql(granularity);
        const { clause, params } = this.rangeParams(currentRange);
        const seriesSql = `
            SELECT
                ${bucketExpr} AS bucket,
                uniqExact(candidate_uid) AS visitors,
                count() AS pageviews
            FROM ${TABLE_NAME}
            WHERE ${clause}${botFilter} AND event_type = 'page'
            GROUP BY bucket
            ORDER BY bucket ASC
        `;
        // Top 3 paths per bucket for the tooltip. `LIMIT 3 BY bucket` keeps the
        // three highest-hit paths of each bucket server-side, so the payload is
        // bounded (3 × bucket count) regardless of how many distinct URLs a
        // bucket saw — no client-side trimming of an unbounded path list.
        const pathsSql = `
            SELECT ${bucketExpr} AS bucket, path, count() AS hits
            FROM ${TABLE_NAME}
            WHERE ${clause}${botFilter} AND event_type = 'page'
            GROUP BY bucket, path
            ORDER BY bucket ASC, hits DESC, path ASC
            LIMIT 3 BY bucket
        `;
        // Top 3 countries per bucket for the tooltip, measured as DISTINCT
        // VISITORS (`uniqExact(candidate_uid)`) — a country is an attribute of the
        // visitor, so a single person refreshing a page must not inflate their
        // country's count. This matches the module's primary-measure convention
        // (visitors, not raw hits) used by the Geo panel and every other
        // dashboard read; only "Most viewed" (topPaths) stays a page-view count,
        // because a view is the thing being counted there. Scoped to `page` rows
        // so bot-only bootstrap countries never surface; NULL country is dropped
        // so a hover lists only nameable origins. `LIMIT 3 BY bucket` bounds the
        // payload to 3 × bucket count.
        const countriesSql = `
            SELECT ${bucketExpr} AS bucket, country, uniqExact(candidate_uid) AS visitors
            FROM ${TABLE_NAME}
            WHERE ${clause}${botFilter} AND event_type = 'page' AND country IS NOT NULL
            GROUP BY bucket, country
            ORDER BY bucket ASC, visitors DESC, country ASC
            LIMIT 3 BY bucket
        `;
        // Top 3 sources per bucket, measured as DISTINCT VISITORS by first-touch
        // origin — "where did this bucket's visitors come from?", not "how many
        // page views arrived from each origin". A source is a property of the
        // visitor (their first touch), so one person browsing several pages counts
        // once for their origin, matching topCountries and the module's
        // visitor-primary convention. Source lives only on the first-touch
        // `bootstrap` row (a `page` row's referrer is the site's own domain), so
        // each bucket's page-viewing visitor is LEFT-joined to their earliest
        // bootstrap source — `argMin(source, timestamp)` over the same
        // `sourceBucketExpr` getTrafficSources uses (referrer domain, then
        // `utm_source`, then `source_app`, then `direct`). The join is
        // LEFT (not INNER) so a visitor whose tid has no retained bootstrap row
        // still counts: the middleware bootstrap is best-effort and swallows
        // failures, so outages/deploys and pre-feature tids leave page-only tids
        // permanently. Those unmatched visitors bucket to '(unattributed)' — a
        // distinct sentinel, never folded into 'direct' (which means "no
        // referrer", not "no record"). `candidate_uid` is carried out of the page
        // subquery so the outer `uniqExact` can dedupe a visitor's many page rows
        // to one per source. Under this codebase's join_use_nulls=0 an unmatched
        // source fills as '' (not NULL); if that ever flips, the guard must also
        // test IS NULL. `LIMIT 3 BY bucket` bounds the payload.
        const sourcesSql = `
            SELECT bucket, source, uniqExact(candidate_uid) AS visitors
            FROM (
                SELECT
                    pv.bucket AS bucket,
                    pv.candidate_uid AS candidate_uid,
                    if(src.source = '', '(unattributed)', src.source) AS source
                FROM (
                    SELECT ${bucketExpr} AS bucket, candidate_uid
                    FROM ${TABLE_NAME}
                    WHERE ${clause}${botFilter} AND event_type = 'page'
                ) AS pv
                LEFT JOIN (
                    SELECT candidate_uid,
                        argMin(${sourceBucketExpr('referer', 'utm_source', 'source_app')}, timestamp) AS source
                    FROM ${TABLE_NAME}
                    WHERE event_type = 'bootstrap' AND ${this.pageVisitorMembership(clause, botFilter)}
                    GROUP BY candidate_uid
                ) AS src USING (candidate_uid)
            )
            GROUP BY bucket, source
            ORDER BY bucket ASC, visitors DESC, source ASC
            LIMIT 3 BY bucket
        `;

        try {
            const [current, previous, seriesRows, pathRows, countryRows, sourceRows] = await Promise.all([
                fetchKpis(currentRange),
                fetchKpis(previousRange),
                this.clickhouse.query<{ bucket: string; visitors: string | number; pageviews: string | number }>(seriesSql, params),
                this.clickhouse.query<{ bucket: string; path: string; hits: string | number }>(pathsSql, params),
                this.clickhouse.query<{ bucket: string; country: string; visitors: string | number }>(countriesSql, params),
                this.clickhouse.query<{ bucket: string; source: string; visitors: string | number }>(sourcesSql, params)
            ]);

            // Zero-fill every bucket in the window, then overlay the rows.
            const buckets = buildTrendBuckets<IOverviewTrendPoint>(range.since, until, granularity, key => ({
                bucket: key, visitors: 0, pageviews: 0, topPaths: [], topCountries: [], topSources: []
            }));
            for (const row of seriesRows) {
                const point = buckets.get(trendBucketKey(granularity, row.bucket));
                if (point) {
                    point.visitors = Number(row.visitors);
                    point.pageviews = Number(row.pageviews);
                }
            }
            // Overlay the per-bucket top paths. Rows arrive pre-sorted
            // (hits desc) and appending preserves that order, so each point's
            // topPaths stays ranked.
            for (const row of pathRows) {
                const point = buckets.get(trendBucketKey(granularity, row.bucket));
                if (point) {
                    point.topPaths.push({ path: String(row.path), hits: Number(row.hits) });
                }
            }
            // Overlay the per-bucket top countries — same ordering guarantee as
            // paths (rows arrive visitors-desc, appending preserves rank).
            for (const row of countryRows) {
                const point = buckets.get(trendBucketKey(granularity, row.bucket));
                if (point) {
                    point.topCountries.push({ country: String(row.country), visitors: Number(row.visitors) });
                }
            }
            // Overlay the per-bucket top sources — same ordering guarantee.
            for (const row of sourceRows) {
                const point = buckets.get(trendBucketKey(granularity, row.bucket));
                if (point) {
                    point.topSources.push({ source: String(row.source), visitors: Number(row.visitors) });
                }
            }

            return { granularity, current, previous, series: Array.from(buckets.values()) };
        } catch (error) {
            this.logger.warn({ error }, 'Failed to read overview trend');
            return { granularity, current: emptyKpis(), previous: emptyKpis(), series: [] };
        }
    }

    /**
     * Windowed redirect-hit analytics for the Redirects tab: a headline total
     * with a human/bot split, a zero-filled hits-over-time series, and a
     * per-pattern breakdown.
     *
     * Reads `redirect_events`, which is NOT tid-keyed, so this deliberately does
     * NOT go through {@link rangeParams} — that helper injects the
     * `candidate_uid NOT IN (…)` ignore-list filter, which has no meaning here.
     * The window clause is built standalone. Bucketing matches
     * {@link getOverviewTrend}: hourly for windows ≤ 48h (a day-bucketed "24h"
     * view is one bar), daily otherwise, with every empty bucket emitted as an
     * explicit zero so gaps read as "no redirects", not missing chart segments.
     *
     * @param range - Inclusive date window.
     * @param excludeBots - Restrict the series and per-pattern counts to
     *   human-classified hits. The human/bot split totals are always unfiltered.
     * @returns Granularity, totals, the bucket series, and the per-pattern table.
     */
    async getRedirectAnalytics(range: IAnalyticsDateRange, excludeBots = false): Promise<IRedirectAnalytics> {
        const until = range.until ?? new Date();
        const granularity = resolveTrendGranularity(range.since, until);

        if (!this.clickhouse) {
            return { granularity, total: 0, humanTotal: 0, botTotal: 0, series: [], byPattern: [] };
        }

        // Standalone window clause — deliberately NOT rangeParams: redirect_events
        // has no candidate_uid, so the ignore-list filter must not be applied.
        const params: Record<string, unknown> = { since: formatClickHouseDateTime64Utc(range.since) };
        let clause = 'timestamp >= parseDateTimeBestEffort({since:String})';
        if (range.until) {
            params.until = formatClickHouseDateTime64Utc(range.until);
            clause += ' AND timestamp <= parseDateTimeBestEffort({until:String})';
        }
        // redirect_events.bot_class is always populated (no legacy NULL rows), so
        // humans-only is a plain equality, unlike traffic_events' NULL-tolerant filter.
        const botFilter = excludeBots ? " AND bot_class = 'human'" : '';

        const bucketExpr = trendBucketSql(granularity);
        // Totals are always unfiltered so the UI can show the human/bot split
        // regardless of the active filter; `total` is derived in JS below.
        const totalsSql = `
            SELECT count() AS allTotal, countIf(bot_class = 'human') AS humanTotal
            FROM ${REDIRECT_EVENTS_TABLE_NAME}
            WHERE ${clause}
        `;
        const seriesSql = `
            SELECT ${bucketExpr} AS bucket, count() AS hits
            FROM ${REDIRECT_EVENTS_TABLE_NAME}
            WHERE ${clause}${botFilter}
            GROUP BY bucket
            ORDER BY bucket ASC
        `;
        // Latest destination/permanent per pattern via argMax(timestamp) so a
        // retargeted rule reports its current target, not a stale one.
        const byPatternSql = `
            SELECT
                pattern,
                argMax(destination, timestamp) AS destination,
                argMax(permanent, timestamp) AS permanent,
                count() AS hits
            FROM ${REDIRECT_EVENTS_TABLE_NAME}
            WHERE ${clause}${botFilter}
            GROUP BY pattern
            ORDER BY hits DESC, pattern ASC
            LIMIT {limit:UInt32}
        `;

        try {
            const [totalsRows, seriesRows, patternRows] = await Promise.all([
                this.clickhouse.query<{ allTotal: string | number; humanTotal: string | number }>(totalsSql, params),
                this.clickhouse.query<{ bucket: string; hits: string | number }>(seriesSql, params),
                this.clickhouse.query<{ pattern: string; destination: string; permanent: string | number; hits: string | number }>(
                    byPatternSql,
                    { ...params, limit: REDIRECT_PATTERN_LIMIT }
                )
            ]);

            const allTotal = Number(totalsRows[0]?.allTotal ?? 0);
            const humanTotal = Number(totalsRows[0]?.humanTotal ?? 0);
            const botTotal = allTotal - humanTotal;
            const total = excludeBots ? humanTotal : allTotal;

            // Zero-fill every bucket in the window, then overlay the rows so a
            // gap renders as an explicit zero rather than a missing segment.
            const buckets = buildTrendBuckets<IRedirectTrendPoint>(range.since, until, granularity, key => ({ bucket: key, hits: 0 }));
            for (const row of seriesRows) {
                const point = buckets.get(trendBucketKey(granularity, row.bucket));
                if (point) {
                    point.hits = Number(row.hits);
                }
            }

            const byPattern: IRedirectPatternStat[] = patternRows.map(r => ({
                pattern: String(r.pattern),
                destination: String(r.destination),
                permanent: Number(r.permanent) === 1,
                hits: Number(r.hits)
            }));

            return { granularity, total, humanTotal, botTotal, series: Array.from(buckets.values()), byPattern };
        } catch (error) {
            this.logger.warn({ error }, 'Failed to read redirect analytics');
            return { granularity, total: 0, humanTotal: 0, botTotal: 0, series: [], byPattern: [] };
        }
    }

    /**
     * Distinct visitors active in the last five minutes — the "online now"
     * counter every analytics platform headlines.
     *
     * @param excludeBots - Restrict to human-classified rows (NULL kept).
     * @returns The live visitor count (0 when ClickHouse is unavailable).
     */
    async getLiveVisitorCount(excludeBots = false): Promise<number> {
        if (!this.clickhouse) return 0;
        const botFilter = excludeBots ? ` AND ${HUMAN_ROWS_FILTER}` : '';
        // "Online now" builds its own 5-minute window rather than going through
        // rangeParams, so apply the ignore-list exclusion directly — otherwise
        // an ignored operator refreshing the dashboard shows up in the counter.
        const excluded = this.ignoredUsersExclusion();
        const sql = `
            SELECT uniqExactIf(candidate_uid, event_type = 'page') AS visitors
            FROM ${TABLE_NAME}
            WHERE timestamp > now() - INTERVAL 5 MINUTE${botFilter}${excluded.fragment}
        `;
        try {
            const rows = await this.clickhouse.query<{ visitors: string | number }>(sql, { ...excluded.params });
            return Number(rows[0]?.visitors ?? 0);
        } catch (error) {
            this.logger.warn({ error }, 'Failed to read live visitor count');
            return 0;
        }
    }

    /**
     * Source networks (salted /24 or /48 hashes) whose in-window request volume
     * exceeds {@link HIGH_VOLUME_SUBNET_MIN_REQUESTS}. Surfaced to the operator
     * as an annotation on the Visitors tab — a "this network looks automated"
     * hint the admin can act on — never used to drop visitors, because busy
     * shared egress points (offices, VPNs, carriers) legitimately concentrate
     * many real people. Not bot-filtered: the flag is about raw source volume,
     * independent of any `bot_class` guess.
     *
     * @param range - Inclusive date window.
     * @param limit - Max networks to return, highest volume first.
     * @returns Flagged networks with request / visitor / page-visitor counts.
     */
    async getHighVolumeSubnets(range: IAnalyticsDateRange, limit = 20): Promise<IHighVolumeSubnet[]> {
        if (!this.clickhouse) return [];
        const { clause, params } = this.rangeParams(range);
        const sql = `
            SELECT
                subnet_hash AS subnetHash,
                count() AS requests,
                uniqExact(candidate_uid) AS visitors,
                uniqExactIf(candidate_uid, event_type = 'page') AS pageVisitors
            FROM ${TABLE_NAME}
            WHERE ${clause} AND subnet_hash IS NOT NULL
            GROUP BY subnet_hash
            HAVING requests >= ${HIGH_VOLUME_SUBNET_MIN_REQUESTS}
            ORDER BY requests DESC
            LIMIT {limit:UInt32}
        `;
        try {
            const rows = await this.clickhouse.query<{
                subnetHash: string; requests: string | number;
                visitors: string | number; pageVisitors: string | number;
            }>(sql, { ...params, limit });
            return rows.map(r => ({
                subnetHash: r.subnetHash,
                requests: Number(r.requests),
                visitors: Number(r.visitors),
                pageVisitors: Number(r.pageVisitors)
            }));
        } catch (error) {
            this.logger.warn({ error }, 'Failed to read high-volume subnets');
            return [];
        }
    }

    /**
     * Visitors whose global first-seen (across the full table) falls inside the
     * window — the "new arrivals" of the period — newest first, with first-touch
     * attribution and lifetime activity counts.
     *
     * The heavy per-tid grouping is bounded to tids active in the window (a new
     * tid has its first event in-window, so it is always in that set), then
     * `HAVING` keeps only those whose global min timestamp lands in the window.
     * The inner `IN` filters which tids participate, not which of their rows
     * count, so `min`/`max`/`argMin` still see each tid's full history.
     *
     * A tid only qualifies once it has emitted a `page` event *inside the
     * window* (the canonical Unique Visitor rule — see the note by
     * {@link SESSION_GAP_SECONDS}); the `HAVING countIf(event_type = 'page' AND
     * <window>) > 0` guard enforces it on both the page and count queries. The
     * window predicate matters for custom past-dated ranges: the outer scan is
     * full-history (so `argMin` sees each tid's earliest event), so an unscoped
     * page count would wrongly qualify a tid whose bootstrap is in-window but
     * whose only page beacon arrives after the range end. First-touch
     * attribution (referrer/landing/country) still reads each tid's earliest
     * event, which is its `bootstrap` row.
     *
     * With `excludeBots`, both the participating-tid set and the grouped rows
     * are restricted to human-classified rows, so crawlers spoofing referrers
     * neither appear as visitors nor contribute attribution.
     *
     * @param range - Inclusive date window.
     * @param limit - Page size.
     * @param skip - Pagination offset.
     * @param excludeBots - Restrict to human-classified rows (NULL kept).
     * @returns A page of new-visitor origins plus the unpaginated total.
     */
    async getNewVisitors(range: IAnalyticsDateRange, limit = 50, skip = 0, excludeBots = false): Promise<INewVisitorsPage> {
        if (!this.clickhouse) return { visitors: [], total: 0 };
        const { clause, params } = this.rangeParams(range);
        const botFilter = excludeBots ? ` AND ${HUMAN_ROWS_FILTER}` : '';
        let firstSeenClause = 'firstSeen >= parseDateTimeBestEffort({since:String})';
        if (range.until) {
            firstSeenClause += ' AND firstSeen <= parseDateTimeBestEffort({until:String})';
        }
        const activeInWindow = `candidate_uid IN (SELECT DISTINCT candidate_uid FROM ${TABLE_NAME} WHERE ${clause}${botFilter})`;
        const sessionWindow = this.sessionRangeParams(range, botFilter);
        // In-window derived-session count per tid (see derivedSessionsSql,
        // start-attributed via sessionRangeParams). The join's right side is
        // time-bounded by the window clause rather than keyed off the paged
        // rows: ClickHouse does not push join-key predicates into a joined
        // subquery (it materializes the right side in full), so bounding by
        // time is what actually caps the scan. For this view the semantics
        // match — every listed visitor was first seen inside the window, so
        // their sessions are in-window anyway.
        // Every nullable first-touch column is read through `argMin(tuple(x)).1`
        // rather than a bare `argMin(x)`: ClickHouse aggregates skip NULL
        // arguments, so a direct arrival (NULL bootstrap referrer) would
        // otherwise fall through to the first `page` row — whose referrer is
        // this site's own domain — and report as a self-referral. Same trap for
        // `country` and the UTM columns. `path`/`device` are non-nullable and
        // need no wrapper.
        const pageSql = `
            SELECT base.*, s.sessionsCount AS sessionsCount
            FROM (
                SELECT
                    candidate_uid AS userId,
                    min(timestamp) AS firstSeen,
                    max(timestamp) AS lastSeen,
                    argMin(tuple(country), timestamp).1 AS country,
                    argMin(tuple(multiIf(referer IS NULL OR referer = '', NULL, domain(referer))), timestamp).1 AS referrerDomain,
                    argMin(path, timestamp) AS landingPage,
                    argMin(device, timestamp) AS device,
                    argMin(tuple(utm_source), timestamp).1 AS utmSource,
                    argMin(tuple(utm_medium), timestamp).1 AS utmMedium,
                    argMin(tuple(utm_campaign), timestamp).1 AS utmCampaign,
                    argMin(tuple(utm_term), timestamp).1 AS utmTerm,
                    argMin(tuple(utm_content), timestamp).1 AS utmContent,
                    argMin(tuple(subnet_hash), timestamp).1 AS subnetHash, -- tuple() preserves a NULL first-touch value; plain argMin skips NULL args
                    countIf(event_type = 'page') AS pageViews -- views are page events only: a bootstrap row is the same navigation as the first page beacon, so count() would add a phantom view per visit-start
                FROM ${TABLE_NAME}
                WHERE ${activeInWindow}${botFilter}
                GROUP BY candidate_uid
                HAVING ${firstSeenClause} AND countIf(event_type = 'page' AND ${clause}) > 0
                ORDER BY firstSeen DESC
                LIMIT {limit:UInt32} OFFSET {skip:UInt32}
            ) AS base
            LEFT JOIN (
                SELECT candidate_uid AS userId, count() AS sessionsCount
                FROM (${this.derivedSessionsSql(sessionWindow.where, sessionWindow.having)})
                GROUP BY candidate_uid
            ) AS s USING (userId)
            ORDER BY firstSeen DESC
        `;
        const countSql = `
            SELECT count() AS total FROM (
                SELECT candidate_uid, min(timestamp) AS firstSeen
                FROM ${TABLE_NAME}
                WHERE ${activeInWindow}${botFilter}
                GROUP BY candidate_uid
                HAVING ${firstSeenClause} AND countIf(event_type = 'page' AND ${clause}) > 0
            )
        `;
        try {
            const [rows, countRows] = await Promise.all([
                this.clickhouse.query<{
                    userId: string; firstSeen: string; lastSeen: string;
                    country: string | null; referrerDomain: string | null;
                    landingPage: string; device: string;
                    utmSource: string | null; utmMedium: string | null; utmCampaign: string | null;
                    utmTerm: string | null; utmContent: string | null;
                    subnetHash: string | null;
                    pageViews: string | number; sessionsCount: string | number;
                }>(pageSql, { ...params, ...sessionWindow.params, limit, skip }),
                this.clickhouse.query<{ total: string | number }>(countSql, params)
            ]);
            const visitors: INewVisitorOrigin[] = rows.map(r => {
                const hasUtm = Boolean(r.utmSource || r.utmMedium || r.utmCampaign || r.utmTerm || r.utmContent);
                return {
                    userId: r.userId,
                    firstSeen: clickHouseDateToIso(String(r.firstSeen)),
                    lastSeen: clickHouseDateToIso(String(r.lastSeen)),
                    country: r.country ?? null,
                    referrerDomain: r.referrerDomain ?? null,
                    landingPage: r.landingPage ?? null,
                    device: r.device,
                    utm: hasUtm
                        ? {
                              source: r.utmSource ?? null,
                              medium: r.utmMedium ?? null,
                              campaign: r.utmCampaign ?? null,
                              term: r.utmTerm ?? null,
                              content: r.utmContent ?? null
                          }
                        : null,
                    searchKeyword: null,
                    sessionsCount: Number(r.sessionsCount),
                    pageViews: Number(r.pageViews),
                    subnetHash: r.subnetHash ?? null
                };
            });
            return { visitors, total: Number(countRows[0]?.total ?? 0) };
        } catch (error) {
            this.logger.warn({ error }, 'Failed to read new visitors');
            return { visitors: [], total: 0 };
        }
    }

    /**
     * Drill-down breakdown for a single referrer source (a referrer domain or
     * `'direct'`): visitor count, top landing pages / countries / devices / UTM
     * campaigns, engagement, and the binary conversion proxy.
     *
     * **Session-scoped, matching {@link getTrafficSources} exactly.** The cohort
     * is every derived session that *starts* in the window whose entry referrer
     * resolves to this source, under the same {@link sessionSourceExpr} and
     * {@link acquisitionSessionFilter} the aggregate panel uses — so a value
     * shown there always round-trips here. The attribution sections break those
     * sessions down by their entry hit's path, country, device, and UTM; the
     * percentage denominator is the cohort's session count.
     *
     * Keeping the two in lockstep is the whole point. A first-touch cohort here
     * over a session-scoped aggregate row diverged visibly: a visitor first
     * acquired direct and returning from Google counted in the Google row, yet
     * had no in-window Google `bootstrap` row, so the expanded panel came back
     * empty underneath a non-empty row.
     *
     * Engagement's `avgPageViews` and conversion still read the cohort's full
     * in-window clickstream, because `user_id` lives on the event rows rather
     * than on a derived session.
     *
     * @param range - Inclusive date window.
     * @param source - Referrer domain (e.g. `'duckduckgo.com'`) or `'direct'`.
     * @param excludeBots - Restrict to human-classified rows (NULL kept).
     * @returns The source breakdown, or an empty shell when the source has no
     *          sessions starting in the window.
     */
    async getTrafficSourceDetails(range: IAnalyticsDateRange, source: string, excludeBots = false): Promise<ITrafficSourceDetailsResult> {
        const empty: ITrafficSourceDetailsResult = {
            source,
            visitors: 0,
            landingPages: [],
            countries: [],
            devices: [],
            utmCampaigns: [],
            searchKeywords: [],
            engagement: { avgSessions: 0, avgPageViews: 0, avgDuration: 0 },
            conversion: { walletsConnected: 0, walletsVerified: 0, conversionRate: 0 }
        };
        if (!this.clickhouse) return empty;
        const { clause, params } = this.rangeParams(range);
        const botFilter = excludeBots ? ` AND ${HUMAN_ROWS_FILTER}` : '';
        // Session scan: time-widened by one gap with start-attribution (see
        // sessionRangeParams) so boundary sessions land in exactly one window,
        // matching the overview KPIs and the aggregate source panel.
        const sessionWindow = this.sessionRangeParams(range, botFilter);
        const siteHost = await this.resolveSiteHost();
        const acquisitionOnly = this.acquisitionSessionFilter(siteHost);
        // The cohort: sessions whose entry hit attributes to this source. The
        // predicate is assembled from the same two helpers getTrafficSources
        // uses, so the two cannot drift apart.
        const sessionCohort = `
            SELECT * FROM (${this.derivedSessionsSql(sessionWindow.where, sessionWindow.having, { includeAcquisition: true })})
            WHERE ${this.sessionSourceExpr()} = {source:String}${acquisitionOnly ? ` AND ${acquisitionOnly}` : ''}
        `;
        // The cohort's full in-window clickstream (all event types) — needed
        // only for conversion and total page events, which read `user_id` and
        // raw event rows rather than derived sessions.
        const where = `${clause}${botFilter} AND candidate_uid IN (
            SELECT DISTINCT candidate_uid FROM (${sessionCohort})
        )`;
        const p = { ...params, ...sessionWindow.params, ...(siteHost ? { siteHost } : {}), source };
        const round1 = (n: number): number => Math.round(n * 10) / 10;
        try {
            // The session aggregate leads: it defines the cohort, so when it is
            // empty there is nothing to drill into and the clickstream read
            // would be scoped to an empty IN-list anyway.
            const sessionRows = await this.clickhouse.query<{
                visitors: string | number; sessions: string | number;
                avgDurationS: string | number | null;
            }>(`
                SELECT
                    uniqExact(candidate_uid) AS visitors,
                    count() AS sessions,
                    avg(duration_s) AS avgDurationS
                FROM (${sessionCohort})
            `, p);
            const visitors = Number(sessionRows[0]?.visitors ?? 0);
            if (!visitors) return empty;
            const sessions = Number(sessionRows[0]?.sessions ?? 0);
            const avgDurationS = Number(sessionRows[0]?.avgDurationS ?? 0);

            const summaryRows = await this.clickhouse.query<{
                pageEvents: string | number; converted: string | number;
            }>(`
                SELECT
                    countIf(event_type = 'page') AS pageEvents,
                    uniqExactIf(candidate_uid, user_id IS NOT NULL) AS converted
                FROM ${TABLE_NAME}
                WHERE ${where}
            `, p);
            const pageEvents = Number(summaryRows[0]?.pageEvents ?? 0);
            const converted = Number(summaryRows[0]?.converted ?? 0);
            // Each breakdown row's share of the cohort's sessions — the unit
            // the rows are now counted in.
            const pct = (count: number): number => (sessions > 0 ? round1((count / sessions) * 100) : 0);

            // All four break the same session cohort down by its entry hit, so
            // every row sums to the session count `pct` divides by.
            const [landingRows, countryRows, deviceRows, utmRows] = await Promise.all([
                this.clickhouse.query<{ path: string; count: string | number }>(`
                    SELECT entry_path AS path, count() AS count FROM (${sessionCohort})
                    WHERE entry_path != ''
                    GROUP BY path ORDER BY count DESC LIMIT 10
                `, p),
                this.clickhouse.query<{ country: string; count: string | number }>(`
                    SELECT entry_country AS country, count() AS count FROM (${sessionCohort})
                    WHERE entry_country IS NOT NULL
                    GROUP BY country ORDER BY count DESC LIMIT 30
                `, p),
                this.clickhouse.query<{ device: string; count: string | number }>(`
                    SELECT entry_device AS device, count() AS count FROM (${sessionCohort})
                    GROUP BY device ORDER BY count DESC
                `, p),
                // UTM tags come from the entry page's URL, so only a session
                // that began on a tagged link carries them, and this table is
                // usually sparse relative to the others. Page rows recorded
                // before the beacon began sending UTM carry none at all —
                // campaign-performance remains the surface with full paid
                // attribution.
                this.clickhouse.query<{ source: string | null; medium: string | null; campaign: string | null; count: string | number }>(`
                    SELECT
                        entry_utm_source AS source, entry_utm_medium AS medium,
                        entry_utm_campaign AS campaign, count() AS count
                    FROM (${sessionCohort})
                    WHERE ${utmTaggedPredicate('entry_')}
                    GROUP BY source, medium, campaign ORDER BY count DESC LIMIT 10
                `, p)
            ]);

            return {
                source,
                visitors,
                landingPages: landingRows.map(r => ({ path: r.path, count: Number(r.count), percentage: pct(Number(r.count)) })),
                countries: countryRows.map(r => ({ country: r.country, count: Number(r.count), percentage: pct(Number(r.count)) })),
                devices: deviceRows.map(r => ({ device: r.device, count: Number(r.count), percentage: pct(Number(r.count)) })),
                utmCampaigns: utmRows.map(r => ({
                    source: r.source ?? '(none)',
                    medium: r.medium ?? '(none)',
                    campaign: r.campaign ?? '(none)',
                    count: Number(r.count)
                })),
                searchKeywords: [],
                engagement: {
                    avgSessions: round1(sessions / visitors),
                    avgPageViews: round1(pageEvents / visitors),
                    avgDuration: Math.round(avgDurationS)
                },
                conversion: {
                    walletsConnected: 0,
                    walletsVerified: 0,
                    conversionRate: round1((converted / visitors) * 100)
                }
            };
        } catch (error) {
            this.logger.warn({ error }, 'Failed to read traffic source details');
            return empty;
        }
    }

    /**
     * The unified Visitors read: one row per tid that qualifies as a Visitor in
     * the window, carrying first-touch acquisition and in-window behaviour
     * together, newest activity first.
     *
     * One read rather than three (new arrivals, anonymous activity, registered
     * activity), because those are not subsets of one population — two key on
     * `candidate_uid` and one on `user_id` — so separately they cannot show that a
     * visitor is returning *and* registered, and a bot filter can reach one but
     * not the others. A single tid-keyed read makes new vs returning and anonymous
     * vs registered two orthogonal attributes of one row, and gives the bot filter
     * exactly one place to apply.
     *
     * @param range - Inclusive date window.
     * @param limit - Page size.
     * @param skip - Pagination offset.
     * @param excludeBots - Restrict to human-classified rows (NULL kept) — the
     *   "exclude known bots" rule, applied to membership, aggregation, and
     *   sessions alike so one row cannot be counted under two policies.
     * @param accountId - Optional Better Auth account id. Narrows the table to
     *   every tid that account has ever browsed under, which is how an operator
     *   recovers the per-account view a tid-keyed table cannot show natively —
     *   one account with three browsers is three rows, and this collects them.
     * @returns A page of visitor rows plus the unpaginated visitor total.
     */
    async getVisitors(range: IAnalyticsDateRange, limit = 50, skip = 0, excludeBots = false, accountId?: string): Promise<IVisitorsPage> {
        if (!this.clickhouse) return { rows: [], total: 0 };
        const { clause, params } = this.rangeParams(range);
        const botFilter = excludeBots ? ` AND ${HUMAN_ROWS_FILTER}` : '';
        // Unwindowed on purpose: the account's tids are identified by every tid
        // that ever logged in as them, then the window still bounds which of
        // those qualify as visitors — matching the ignore list's whole-person
        // resolution rather than "tids that logged in during this window".
        let accountFilter = '';
        if (accountId) {
            params.accountId = accountId;
            accountFilter = ` AND candidate_uid IN (
                SELECT DISTINCT candidate_uid FROM ${TABLE_NAME} WHERE user_id = {accountId:String}
            )`;
        }
        // Population = the canonical Visitor rule: a tid that emitted a `page`
        // event in the window. Membership does all the filtering (window, bots,
        // ignore list), which is why the outer scan needs no HAVING — every tid
        // it groups already qualifies.
        const membership = this.pageVisitorMembership(clause, botFilter);
        // Two time semantics live in one GROUP BY, deliberately. Acquisition
        // (`argMin(..., timestamp)`) reads the tid's *earliest* row whenever it
        // happened, so a returning visitor still shows the source that first
        // brought them; behaviour (`...If(..., <clause>)`) is clamped to the
        // window. Mixing them is the point — no single-window read can explain
        // where a returning visitor originally came from.
        //
        // `tuple(x)` wrappers preserve a NULL first-touch value that a bare
        // argMin/argMax would skip over in favour of a later non-NULL row.
        // This matters most for `referer`: only the bootstrap row carries a
        // true external referrer, so a direct arrival's NULL would otherwise
        // lose to the first `page` row — whose referrer is this site's own
        // domain — and every direct visitor would read as a self-referral.
        // Same for the nullable UTM columns, where a bare argMin would select
        // a returning visitor's later campaign tags over their untagged first
        // touch, quietly re-attributing them under a first-touch doctrine.
        const inWindowPage = `event_type = 'page' AND ${clause}`;
        const rowsSql = `
                SELECT
                    candidate_uid AS id,
                    argMaxIf(user_id, timestamp, user_id IS NOT NULL AND ${clause}) AS accountId,
                    min(timestamp) AS firstSeen,
                    maxIf(timestamp, ${clause}) AS lastSeen,
                    countIf(${inWindowPage}) AS pageViews,
                    uniqExactIf(path, ${inWindowPage}) AS distinctPaths,
                    argMaxIf(path, timestamp, ${inWindowPage}) AS lastPath,
                    argMin(tuple(channel), timestamp).1 AS channel,
                    argMin(tuple(multiIf(referer IS NULL OR referer = '', NULL, domain(referer))), timestamp).1 AS referrerDomain,
                    argMin(path, timestamp) AS landingPage,
                    argMin(tuple(utm_source), timestamp).1 AS utmSource,
                    argMin(tuple(utm_medium), timestamp).1 AS utmMedium,
                    argMin(tuple(utm_campaign), timestamp).1 AS utmCampaign,
                    argMin(tuple(utm_term), timestamp).1 AS utmTerm,
                    argMin(tuple(utm_content), timestamp).1 AS utmContent,
                    argMaxIf(tuple(country), timestamp, ${clause}).1 AS country,
                    argMaxIf(device, timestamp, ${clause}) AS device,
                    argMaxIf(tuple(bot_class), timestamp, ${clause}).1 AS botClass,
                    argMin(tuple(subnet_hash), timestamp).1 AS subnetHash,
                    -- Paired with subnetHash on the same first-touch row; the UA
                    -- follows device/botClass to the latest in-window row so the
                    -- three cannot disagree. See IVisitorRow for why they differ.
                    argMin(tuple(ip_hash), timestamp).1 AS ipHash,
                    argMaxIf(tuple(user_agent), timestamp, ${clause}).1 AS userAgent
                FROM ${TABLE_NAME}
                WHERE ${membership}${botFilter}${accountFilter}
                GROUP BY candidate_uid
                ORDER BY lastSeen DESC
                LIMIT {limit:UInt32} OFFSET {skip:UInt32}
        `;
        // Counting the membership set directly is far cheaper than a uniqExact
        // over every row those tids ever wrote.
        const countSql = `
            SELECT count() AS total FROM (
                SELECT DISTINCT candidate_uid FROM ${TABLE_NAME}
                WHERE ${clause}${botFilter}${accountFilter} AND event_type = 'page'
            )
        `;
        try {
            const [rows, countRows] = await Promise.all([
                this.clickhouse.query<{
                    id: string; accountId: string | null; firstSeen: string; lastSeen: string;
                    pageViews: string | number; distinctPaths: string | number; lastPath: string | null;
                    channel: string | null; referrerDomain: string | null; landingPage: string | null;
                    utmSource: string | null; utmMedium: string | null; utmCampaign: string | null;
                    utmTerm: string | null; utmContent: string | null;
                    country: string | null; device: string; botClass: string | null;
                    subnetHash: string | null; ipHash: string | null; userAgent: string | null;
                }>(rowsSql, { ...params, limit, skip }),
                this.clickhouse.query<{ total: string | number }>(countSql, params)
            ]);
            return {
                rows: rows.map(r => {
                    const hasUtm = Boolean(r.utmSource || r.utmMedium || r.utmCampaign || r.utmTerm || r.utmContent);
                    const firstSeen = clickHouseDateToIso(String(r.firstSeen));
                    return {
                        id: r.id,
                        accountId: r.accountId || null,
                        // Derived here rather than in SQL so the comparison uses
                        // the same ISO strings the client renders — a SQL
                        // boolean would be a second, silently divergent
                        // definition of the window boundary.
                        isNew: new Date(firstSeen).getTime() >= range.since.getTime(),
                        firstSeen,
                        lastSeen: clickHouseDateToIso(String(r.lastSeen)),
                        pageViews: Number(r.pageViews),
                        distinctPaths: Number(r.distinctPaths),
                        lastPath: r.lastPath || null,
                        // Prefer the stored write-time classification; for
                        // pre-migration-016 rows (channel NULL, retained up to
                        // 18 months) reclassify from the first-touch signals the
                        // row already carries, mirroring getTrafficSources. The
                        // UTM columns come from the same argMin first-touch row,
                        // so paid tagging still beats the referrer heuristic.
                        // Click-ID *values* are never stored, so an auto-tagged
                        // paid landing with no UTM tags reads organic here — the
                        // same limit the sources panel already accepts.
                        channel: r.channel ?? classifyChannel({
                            refererDomain: r.referrerDomain ?? null,
                            utmMedium: r.utmMedium ?? null,
                            utmSource: r.utmSource ?? null
                        }),
                        referrerDomain: r.referrerDomain ?? null,
                        landingPage: r.landingPage || null,
                        utm: hasUtm
                            ? {
                                  source: r.utmSource ?? null,
                                  medium: r.utmMedium ?? null,
                                  campaign: r.utmCampaign ?? null,
                                  term: r.utmTerm ?? null,
                                  content: r.utmContent ?? null
                              }
                            : null,
                        country: r.country ?? null,
                        device: r.device,
                        botClass: r.botClass ?? null,
                        subnetHash: r.subnetHash ?? null,
                        ipHash: r.ipHash ?? null,
                        // Empty string and NULL both mean "no UA recorded"; the
                        // panel renders one placeholder for either.
                        userAgent: r.userAgent || null
                    };
                }),
                total: Number(countRows[0]?.total ?? 0)
            };
        } catch (error) {
            this.logger.warn({ error }, 'Failed to read visitors');
            return { rows: [], total: 0 };
        }
    }

    /**
     * The ordered `page`-event clickstream for a single subject — literally
     * every page the tid or account hit in the window, newest first. Backs the
     * drill-down an operator opens from a {@link IPageActivityRow}.
     *
     * @param subject - `'tid'` matches `candidate_uid` (a UUID); `'user'`
     *   matches `user_id` (an opaque Better Auth id string).
     * @param id - The subject key. For `'tid'` it must be a UUID; a malformed
     *   value yields `[]` rather than a ClickHouse type error.
     * @param range - Inclusive date window.
     * @param limit - Max page hits to return.
     * @returns The subject's page hits, newest first.
     */
    async getPageHits(subject: PageHitSubject, id: string, range: IAnalyticsDateRange, limit = 200): Promise<IPageHit[]> {
        if (!this.clickhouse) return [];
        if (subject === 'tid' && !UUID_V4_REGEX.test(id)) return [];
        const { clause, params } = this.rangeParams(range);
        const subjectExpr = subject === 'tid' ? 'candidate_uid = {id:UUID}' : 'user_id = {id:String}';
        const sql = `
            SELECT timestamp, path, referer, device, country
            FROM ${TABLE_NAME}
            WHERE ${clause} AND event_type = 'page' AND ${subjectExpr}
            ORDER BY timestamp DESC
            LIMIT {limit:UInt32}
        `;
        try {
            const rows = await this.clickhouse.query<{
                timestamp: string; path: string; referer: string | null;
                device: string; country: string | null;
            }>(sql, { ...params, id, limit });
            return rows.map(r => ({
                timestamp: clickHouseDateToIso(String(r.timestamp)),
                path: r.path,
                referer: r.referer ?? null,
                device: r.device,
                country: r.country ?? null
            }));
        } catch (error) {
            this.logger.warn({ error, subject }, 'Failed to read page hits');
            return [];
        }
    }

    /**
     * The condition a goal row's tid must meet to count as a visitor.
     *
     * A goal visitor follows the Visitor rule of the Metrics Contract: a tid
     * with a `page` event in the same window. That keeps a client that calls a
     * goal endpoint directly without ever running the site's JavaScript out of
     * every visitor figure, the same way it is kept out of the dashboard's. A
     * goal with no tid ({@link NO_TID}) is never a visitor.
     *
     * @param windowClause - The goal read's {@link rangeParams} clause, reused
     *   so the membership window, ignore list, and country match the goal scan.
     * @param botFilter - The read's bot-filter fragment, so with bots excluded
     *   a visitor must have a human page event.
     * @param column - The outer column holding the goal's tid.
     * @returns A boolean SQL expression.
     */
    private goalVisitorPredicate(windowClause: string, botFilter: string, column = 'candidate_uid'): string {
        return `${column} != toUUID({noTid:String}) AND ${this.pageVisitorMembership(windowClause, botFilter, column)}`;
    }

    /**
     * Totals for every goal reached in a window: events, visitors, and how
     * many events had no tid to attribute.
     *
     * Goes through {@link rangeParams}, so the ignore list and country scope
     * apply exactly as they do to page views. The ignore list can only drop
     * goals that carry a tid; anonymous goals were already checked against it
     * when they were recorded.
     *
     * @param range - Inclusive window, optionally narrowed to one country.
     * @param excludeBots - Restrict to human-classified goal rows (NULL kept).
     * @param limit - Most goals to return, by events descending.
     * @param goal - Return only this goal's row, so a caller asking about one
     *   goal is never cut off by `limit`. Omit for every goal.
     * @returns One row per goal name, or `[]` without ClickHouse or on failure.
     */
    async getGoalSummary(range: IAnalyticsDateRange, excludeBots = false, limit = 50, goal?: string): Promise<ITrafficGoalSummaryRow[]> {
        let summary: ITrafficGoalSummaryRow[] = [];
        const clickhouse = this.clickhouse;
        if (clickhouse) {
            const { clause, params } = this.rangeParams(range);
            const botFilter = excludeBots ? ` AND ${HUMAN_ROWS_FILTER}` : '';
            const goalFilter = goal ? ' AND goal = {goal:String}' : '';
            const sql = `
                SELECT
                    goal,
                    count() AS events,
                    uniqExactIf(candidate_uid, ${this.goalVisitorPredicate(clause, botFilter)}) AS visitors,
                    countIf(candidate_uid = toUUID({noTid:String})) AS unattributed_events,
                    groupUniqArrayArray(32)(mapKeys(properties)) AS property_keys
                FROM ${TRAFFIC_GOAL_EVENTS_TABLE_NAME}
                WHERE ${clause}${goalFilter}${botFilter}
                GROUP BY goal
                ORDER BY events DESC, goal ASC
                LIMIT {goalLimit:UInt32}
            `;
            try {
                const rows = await clickhouse.query<{
                    goal: string; events: string | number; visitors: string | number;
                    unattributed_events: string | number; property_keys: string[];
                }>(sql, { ...params, noTid: NO_TID, goalLimit: limit, ...(goal ? { goal } : {}) });
                summary = rows.map(r => ({
                    goal: r.goal,
                    events: Number(r.events),
                    visitors: Number(r.visitors),
                    unattributedEvents: Number(r.unattributed_events),
                    propertyKeys: [...(r.property_keys ?? [])].sort()
                }));
            } catch (error) {
                this.logger.warn({ error }, 'Failed to read goal summary');
            }
        }
        return summary;
    }

    /**
     * One goal broken down by the values of one of its properties, such as
     * which market an outbound click pointed at.
     *
     * Events that did not set the property are grouped under a `null` value
     * rather than dropped, so the buckets always add up to the goal's total.
     * A missing key and an explicitly empty value are different buckets: a
     * `Map` subscript returns `''` for both, so `mapContains` decides which of
     * the two a row is, and only a missing key becomes `null`. The key is
     * bound as a parameter; the caller validates it against the property-key
     * rule first.
     *
     * @param range - Inclusive window, optionally narrowed to one country.
     * @param goal - The goal name.
     * @param propertyKey - The property to group by.
     * @param excludeBots - Restrict to human-classified goal rows (NULL kept).
     * @param limit - Most values to return, by events descending.
     * @returns One bucket per value, or `[]` without ClickHouse or on failure.
     */
    async getGoalPropertyBreakdown(
        range: IAnalyticsDateRange,
        goal: string,
        propertyKey: string,
        excludeBots = false,
        limit = 20
    ): Promise<ITrafficGoalPropertyBucket[]> {
        let buckets: ITrafficGoalPropertyBucket[] = [];
        const clickhouse = this.clickhouse;
        if (clickhouse) {
            const { clause, params } = this.rangeParams(range);
            const botFilter = excludeBots ? ` AND ${HUMAN_ROWS_FILTER}` : '';
            const sql = `
                SELECT
                    if(mapContains(properties, {propertyKey:String}), properties[{propertyKey:String}], NULL) AS value,
                    count() AS events,
                    uniqExactIf(candidate_uid, ${this.goalVisitorPredicate(clause, botFilter)}) AS visitors
                FROM ${TRAFFIC_GOAL_EVENTS_TABLE_NAME}
                WHERE ${clause} AND goal = {goal:String}${botFilter}
                GROUP BY value
                ORDER BY events DESC, value ASC
                LIMIT {goalLimit:UInt32}
            `;
            try {
                const rows = await clickhouse.query<{ value: string | null; events: string | number; visitors: string | number }>(
                    sql,
                    { ...params, noTid: NO_TID, goal, propertyKey, goalLimit: limit }
                );
                // `value` is NULL only when the event carried no such key, so an
                // explicitly empty value keeps a bucket of its own.
                buckets = rows.map(r => ({
                    value: r.value,
                    events: Number(r.events),
                    visitors: Number(r.visitors)
                }));
            } catch (error) {
                this.logger.warn({ error, goal, propertyKey }, 'Failed to read goal property breakdown');
            }
        }
        return buckets;
    }

    /**
     * One goal over time, so an operator can see when it was reached rather
     * than only how often across the whole window.
     *
     * Buckets follow the other trend reads ({@link resolveTrendGranularity}):
     * hourly for windows of 48 hours or less, daily otherwise, with every
     * bucket present and zeroed where the goal was not reached. Events and
     * visitors come from the same table, window, ignore list, bot filter, and
     * Visitor rule as {@link getGoalSummary}, so summing a bucket's events
     * across the series gives the summary's event total. Visitors do not sum
     * that way, because one visitor can reach the goal in several buckets.
     *
     * @param range - Inclusive window, optionally narrowed to one country.
     * @param goal - The goal name.
     * @param excludeBots - Restrict to human-classified goal rows (NULL kept).
     * @returns The bucket size and the zero-filled series. The series is empty
     *   without ClickHouse or when the read fails, never a row of zeros, so a
     *   failure cannot read as "nobody reached the goal".
     */
    async getGoalTrend(range: IAnalyticsDateRange, goal: string, excludeBots = false): Promise<ITrafficGoalTrend> {
        const until = range.until ?? new Date();
        const granularity = resolveTrendGranularity(range.since, until);
        let series: ITrafficGoalTrendPoint[] = [];
        const clickhouse = this.clickhouse;
        if (clickhouse) {
            const { clause, params } = this.rangeParams(range);
            const botFilter = excludeBots ? ` AND ${HUMAN_ROWS_FILTER}` : '';
            const bucketExpr = trendBucketSql(granularity);
            const sql = `
                SELECT
                    ${bucketExpr} AS bucket,
                    count() AS events,
                    uniqExactIf(candidate_uid, ${this.goalVisitorPredicate(clause, botFilter)}) AS visitors
                FROM ${TRAFFIC_GOAL_EVENTS_TABLE_NAME}
                WHERE ${clause} AND goal = {goal:String}${botFilter}
                GROUP BY bucket
                ORDER BY bucket ASC
            `;
            try {
                const rows = await clickhouse.query<{ bucket: string; events: string | number; visitors: string | number }>(
                    sql,
                    { ...params, noTid: NO_TID, goal }
                );
                // Zero-fill after the query, as the overview and redirect
                // trends do, so a window ClickHouse rejects fails there rather
                // than allocating one object per bucket first.
                const buckets = buildTrendBuckets<ITrafficGoalTrendPoint>(range.since, until, granularity, key => ({
                    bucket: key, events: 0, visitors: 0
                }));
                for (const row of rows) {
                    const point = buckets.get(trendBucketKey(granularity, row.bucket));
                    if (point) {
                        point.events = Number(row.events);
                        point.visitors = Number(row.visitors);
                    }
                }
                series = Array.from(buckets.values());
            } catch (error) {
                this.logger.warn({ error, goal }, 'Failed to read goal trend');
            }
        }
        return { granularity, series };
    }

    /**
     * One goal attributed to the session it happened in, grouped by that
     * session's source or landing page.
     *
     * A goal belongs to the session of the same tid whose span contains it:
     * the latest session that started at or before the goal (an `ASOF` join on
     * `session_start`), provided the goal came less than one session gap after
     * that session's last page hit. Sessions are built by
     * {@link derivedSessionsSql} and named by {@link sessionSourceExpr}, the
     * same definitions the source and landing-page panels use, so a goal's
     * source is the source that panel would show for its session.
     *
     * Every goal event lands in exactly one bucket, so the buckets add up to
     * the goal's total. Those with no session source or landing page get an
     * explicit bucket instead of vanishing; see {@link TrafficGoalAttributionKind}.
     *
     * The goal scan uses {@link rangeParams}; the session scan uses
     * {@link sessionRangeParams} with a {@link GOAL_SESSION_LOOKBACK_SECONDS}
     * lookback and no session-start filter, because the session a goal fired
     * in may have started before the window. Both apply the ignore list,
     * country scope, and bot filter.
     *
     * @param range - Inclusive window, optionally narrowed to one country.
     * @param goal - The goal name.
     * @param dimension - Group by the session's `source` or its `landing-page`.
     * @param excludeBots - Restrict goal rows and session page rows to humans.
     * @param limit - Most session buckets to return; the special buckets are
     *   always included.
     * @returns Session buckets by events descending, then the special buckets,
     *   or `[]` without ClickHouse or on failure.
     */
    async getGoalAttribution(
        range: IAnalyticsDateRange,
        goal: string,
        dimension: TrafficGoalAttributionDimension,
        excludeBots = false,
        limit = 20
    ): Promise<ITrafficGoalAttributionBucket[]> {
        let buckets: ITrafficGoalAttributionBucket[] = [];
        const clickhouse = this.clickhouse;
        if (clickhouse) {
            const botFilter = excludeBots ? ` AND ${HUMAN_ROWS_FILTER}` : '';
            const goalScope = this.rangeParams(range);
            const sessionWindow = this.sessionRangeParams(range, botFilter, GOAL_SESSION_LOOKBACK_SECONDS);
            const siteHost = await this.resolveSiteHost();
            const arrival = this.acquisitionSessionFilter(siteHost);
            const keyExpr = dimension === 'source' ? this.sessionSourceExpr() : 'entry_path';
            // Special buckets sort first so the LIMIT can never cut them off;
            // the rows are put back in display order below. `matched` is read
            // through coalesce so an unmatched goal reads as unmatched whether
            // the server fills a missing join row with defaults or with NULL
            // (`join_use_nulls`).
            const sql = `
                SELECT
                    multiIf(
                        goal_uid = toUUID({noTid:String}), 'unattributed',
                        coalesce(matched, 0) = 0 OR goal_at >= session_end + INTERVAL ${SESSION_GAP_SECONDS} SECOND, 'no-session',
                        ${arrival ? `NOT ${arrival}` : '0'}, 'resumed-session',
                        'session') AS kind,
                    if(kind = 'session', ${keyExpr}, '') AS bucket,
                    count() AS events,
                    uniqExactIf(goal_uid, ${this.goalVisitorPredicate(goalScope.clause, botFilter, 'goal_uid')}) AS visitors,
                    uniqExactIf(tuple(candidate_uid, session_seq), kind = 'session') AS sessions,
                    anyIf(entry_utm_medium, kind = 'session' AND (entry_referer IS NULL OR entry_referer = '')) AS medium,
                    anyIf(entry_source_app, kind = 'session' AND (entry_referer IS NULL OR entry_referer = '')) AS app
                FROM (
                    SELECT candidate_uid AS goal_uid, timestamp AS goal_at
                    FROM ${TRAFFIC_GOAL_EVENTS_TABLE_NAME}
                    WHERE ${goalScope.clause} AND goal = {goal:String}${botFilter}
                ) AS g
                ASOF LEFT JOIN (
                    SELECT *, 1 AS matched
                    FROM (${this.derivedSessionsSql(sessionWindow.where)})
                ) AS s
                ON g.goal_uid = s.candidate_uid AND g.goal_at >= s.session_start
                GROUP BY kind, bucket
                ORDER BY kind = 'session' ASC, events DESC, bucket ASC
                LIMIT {goalLimit:UInt32}
            `;
            try {
                const rows = await clickhouse.query<{
                    kind: TrafficGoalAttributionKind; bucket: string; events: string | number;
                    visitors: string | number; sessions: string | number; medium: string | null; app: string | null;
                }>(sql, {
                    ...goalScope.params,
                    ...sessionWindow.params,
                    ...(siteHost ? { siteHost } : {}),
                    noTid: NO_TID,
                    goal,
                    goalLimit: limit + Object.keys(GOAL_ATTRIBUTION_LABELS).length
                });
                const mapped = rows.map(r => ({
                    key: r.kind === 'session' ? r.bucket : GOAL_ATTRIBUTION_LABELS[r.kind],
                    kind: r.kind,
                    events: Number(r.events),
                    visitors: Number(r.visitors),
                    sessions: Number(r.sessions),
                    channel: r.kind === 'session' && dimension === 'source'
                        ? sourceBucketChannel(r.bucket, r.medium || null, r.app || null)
                        : null
                }));
                const sessionBuckets = mapped
                    .filter(b => b.kind === 'session')
                    .sort((a, b) => b.events - a.events || a.key.localeCompare(b.key))
                    .slice(0, limit);
                buckets = [...sessionBuckets, ...mapped.filter(b => b.kind !== 'session')];
            } catch (error) {
                this.logger.warn({ error, goal, dimension }, 'Failed to read goal attribution');
            }
        }
        return buckets;
    }

    /**
     * List goal rows one by one, for diagnosing who reached a goal.
     *
     * Shares {@link eventFilterClause} with the `traffic_events` per-event
     * read, so `ipHash`, `subnetHash`, `asn`, `botClass`, `tid`, and
     * `pathPrefix` select goal rows the same way they select page rows. The
     * caller must not set `filter.eventType`, which this table does not have.
     * Sorted on the full sort key so offset paging is stable.
     *
     * @param range - Inclusive window, plus an optional country.
     * @param filter - Validated filters, without `eventType`.
     * @param goal - Keep only this goal, or every goal when omitted.
     * @param limit - Rows to return; the caller caps it.
     * @param offset - Rows to skip.
     * @param order - `newest` (the default) or `oldest` first.
     * @returns The page of rows and whether more matched; empty without
     *   ClickHouse or on failure.
     */
    async listGoalEvents(
        range: IAnalyticsDateRange,
        filter: ITrafficEventFilter,
        goal: string | undefined,
        limit: number,
        offset: number,
        order: 'newest' | 'oldest' = 'newest'
    ): Promise<ITrafficGoalEventListPage> {
        let page: ITrafficGoalEventListPage = { rows: [], hasMore: false };
        const clickhouse = this.clickhouse;
        if (clickhouse) {
            const { clause, params } = this.rangeParams(range);
            const filters = this.eventFilterClause({ ...filter, eventType: undefined });
            const goalFragment = goal ? ' AND goal = {fGoal:String}' : '';
            const direction = order === 'oldest' ? 'ASC' : 'DESC';
            const sql = `
                SELECT
                    timestamp,
                    goal,
                    properties,
                    candidate_uid,
                    user_id IS NOT NULL AS logged_in,
                    analytics_consent,
                    country,
                    device,
                    bot_class,
                    asn,
                    path,
                    ip_hash,
                    subnet_hash
                FROM ${TRAFFIC_GOAL_EVENTS_TABLE_NAME}
                WHERE ${clause}${filters.fragment}${goalFragment}
                ORDER BY timestamp ${direction}, candidate_uid ${direction}
                LIMIT {pageLimit:UInt32} OFFSET {pageOffset:UInt32}
            `;
            try {
                const rows = await clickhouse.query<{
                    timestamp: string; goal: string; properties: Record<string, string> | null;
                    candidate_uid: string; logged_in: number | boolean; analytics_consent: number;
                    country: string | null; device: string; bot_class: string | null; asn: number | null;
                    path: string; ip_hash: string | null; subnet_hash: string | null;
                }>(sql, {
                    ...params,
                    ...filters.params,
                    ...(goal ? { fGoal: goal } : {}),
                    pageLimit: limit + 1,
                    pageOffset: offset
                });
                page = {
                    rows: rows.slice(0, limit).map(row => ({
                        timestamp: clickHouseDateToIso(row.timestamp),
                        goal: row.goal,
                        properties: row.properties ?? {},
                        tid: row.candidate_uid === NO_TID ? null : row.candidate_uid,
                        loggedIn: Boolean(Number(row.logged_in)),
                        analyticsConsent: Number(row.analytics_consent) === 1,
                        country: row.country,
                        device: row.device,
                        botClass: row.bot_class,
                        asn: row.asn === null ? null : Number(row.asn),
                        path: row.path,
                        ipHash: row.ip_hash,
                        subnetHash: row.subnet_hash
                    })),
                    hasMore: rows.length > limit
                };
            } catch (error) {
                this.logger.warn({ error, filter, goal, limit, offset }, 'Failed to list goal events');
            }
        }
        return page;
    }
}

/**
 * Inputs the controller can derive from the request body and cookie state
 * but the request headers cannot supply on their own.
 *
 * Phase 1 forwards a small JSON body alongside the inbound headers so the
 * backend has real visitor context (landing path, UTM params, original
 * referrer captured by the legacy-redirect middleware) on the bootstrap
 * call. The `startSession` payload supplies the same shape from the
 * frontend session-start fetch. Two fields, `botRules` and `firstTouch`, are
 * not request data but what bot classification needs; see their comments.
 */
export interface ITrafficEventBuilderInputs {
    /** Sanitized landing path; falls back to `req.path` when omitted. */
    landingPath?: string;
    /** UTM params parsed from the URL or session-start payload. */
    utm?: {
        source?: string | null;
        medium?: string | null;
        campaign?: string | null;
        term?: string | null;
        content?: string | null;
    };
    /** `document.referrer` reported by the client at landing. */
    originalReferrer?: string | null;
    /**
     * Better Auth user id when the visitor is logged in, else absent.
     * Populates the additive `user_id` column for account attribution.
     */
    userId?: string | null;
    /**
     * Referral code captured first-touch (`tronrelic_ref`), else absent.
     * Populates the additive `referral_code` column.
     */
    referralCode?: string | null;
    /**
     * Session duration in ms, populated for `session_end` events. Maps to the
     * `duration_ms` column; absent (→ null) for every other event type.
     */
    durationMs?: number | null;
    /**
     * Name of an ad-network click-ID query param the middleware detected on
     * the landing URL (e.g. `'gclid'`). Auto-tagged ad clicks carry no UTM,
     * so this is the channel classifier's only paid signal for them. The
     * param's value is never forwarded or stored — only which param appeared.
     */
    clickId?: string | null;
    /**
     * True when the page beacon reported `navigator.webdriver === true`.
     * Not stored in its own column; it feeds `bot_class` only, turning an
     * otherwise human verdict into `bot_other`. See `classifyTrafficRequest`.
     */
    automated?: boolean;
    /**
     * The operator's active bot rules. Not request data like the fields above:
     * the controller passes the matcher so the builder can test the event it
     * assembles. Consulted only when the built-in verdict is `human` and the
     * visitor is not logged in. Omitted means no rules apply.
     */
    botRules?: IBotRuleMatcher;
    /**
     * The same cookie's recent page load, which the caller recalls for `page`
     * events. Two checks compare the event with it: a rule's network-mismatch
     * condition, and the built-in classifier's forged-referrer check, which
     * labels the event `scanner` when that page load forged a search referrer
     * from the same address. Null or omitted on every other event.
     */
    firstTouch?: IFirstTouchSnapshot | null;
}

/**
 * Build an `ITrafficEvent` from an Express request and a candidate UUID.
 *
 * Centralizes "request → ITrafficEvent" mapping so both the bootstrap
 * controller (Phase 2) and the session-start controller (Phase 3) emit
 * rows with the same shape. The geo / device helpers are reused from
 * `geo.service.ts` so the device-category and country-derivation rules
 * stay in one place.
 *
 * The builder never throws — every dimension is `Nullable` in the
 * ClickHouse schema, so missing or malformed input collapses to `null`
 * rather than failing the inbound request.
 *
 * @param eventType - Categorical kind of event (`'bootstrap'` or
 *   `'session_start'`). Future event types extend the union without a
 *   schema change since the column is `LowCardinality(String)`.
 * @param candidateUid - UUID v4 the cookie is anchored to. The caller is
 *   responsible for resolving merge tombstones to the canonical id
 *   before emitting; otherwise analytics split across stale/canonical
 *   ids and Phase 3's first-touch lookup misses.
 * @param req - Express request whose headers carry the visitor's
 *   browser context (UA, Referer, Sec-CH-UA*, Sec-Fetch-*) and whose IP
 *   resolves the country dimension. Headers default to `{}` when
 *   absent, keeping the builder safe to call with stub requests in
 *   tests.
 * @param inputs - Optional extra context the controller derived from
 *   the request body or cookie state and that headers cannot supply on
 *   their own (`landingPath`, `utm`, `originalReferrer`). See
 *   `ITrafficEventBuilderInputs` for per-field docs. Defaults to `{}`
 *   so callers that only have request-level context (none of the body
 *   payload) can call the builder without a sentinel object.
 */
export function buildTrafficEvent(
    eventType: TrafficEventType,
    candidateUid: string,
    req: Request,
    inputs: ITrafficEventBuilderInputs = {}
): ITrafficEvent {
    const headers = req.headers ?? {};
    const userAgent = readSingleHeader(headers['user-agent']);
    const referer = readSingleHeader(headers['referer']);
    const acceptLanguage = readSingleHeader(headers['accept-language']);
    const secChUa = readSingleHeader(headers['sec-ch-ua']);
    const secChUaMobile = readSingleHeader(headers['sec-ch-ua-mobile']);
    const secChUaPlatform = readSingleHeader(headers['sec-ch-ua-platform']);
    const secFetchDest = readSingleHeader(headers['sec-fetch-dest']);
    const secFetchMode = readSingleHeader(headers['sec-fetch-mode']);
    const secFetchSite = readSingleHeader(headers['sec-fetch-site']);
    const cfRay = readSingleHeader(headers['cf-ray']);
    // Trust CF-IPCountry only when CF-Ray attests the hop was Cloudflare.
    // A direct-to-origin client can spoof both together, so this is row
    // consistency (cf columns populate as a set), not a security boundary —
    // the real enforcement is the origin firewall allow-listing Cloudflare.
    const cfIpCountry = cfRay ? normalizeCountryCode(readSingleHeader(headers['cf-ipcountry'])) : null;
    // The region header carries only the region part, so it is combined with
    // the attested country, and under the same CF-Ray rule.
    const cfRegion = cfRay ? normalizeRegionCode(cfIpCountry, readSingleHeader(headers[REGION_HEADER])) : null;
    const asn = readCloudflareAsn(headers);
    // Written on every row, not only bootstrap rows, because the
    // session-scoped source reads attribute from `page` rows.
    const sourceApp = classifySourceApp(userAgent);

    const utm = inputs.utm ?? {};
    const path = inputs.landingPath ?? (typeof req.path === 'string' ? req.path : '/');
    // Resolved once and shared by the country lookup and both source hashes;
    // the raw address never leaves this scope (privacy design — only the
    // derived country and keyed hashes are stored).
    const clientIP = getClientIP({ ip: req.ip, headers });
    const country = cfIpCountry ?? getCountryFromIP(clientIP);
    const userId = inputs.userId ?? null;
    const ipHash = getIpHash(clientIP);

    // A page report inherits `scanner` from its own page load when that page
    // load forged a search referrer from this same address. A logged-in
    // visitor is exempt, as from the bot rules: an account holder is a real
    // person, and login state is only known on page reports.
    const forgedReferrerPageLoad = eventType === 'page'
        && userId === null
        && isFromForgedReferrerPageLoad(inputs.firstTouch ?? null, ipHash);

    // Built-in verdict first; the operator's rules are consulted only when it
    // reads `human`, and never for a logged-in visitor. A page report is judged
    // by the landing referrer the browser reported, a page load by its header.
    const builtInClass = classifyTrafficRequest({
        userAgent,
        path,
        referer,
        secFetchSite,
        automated: inputs.automated === true,
        forgedReferrerPageLoad
    });
    const ruled = applyBotRules(builtInClass, inputs.botRules, {
        eventType: eventType === 'page' ? 'page' : 'bootstrap',
        loggedIn: userId !== null,
        asn,
        country,
        userAgent,
        path,
        referrer: eventType === 'page' ? inputs.originalReferrer : referer,
        firstTouch: inputs.firstTouch ?? null,
        now: Date.now()
    });

    return {
        event_type: eventType,
        timestamp: new Date(),
        candidate_uid: candidateUid,
        user_id: userId,
        referral_code: inputs.referralCode ?? null,
        duration_ms: inputs.durationMs ?? null,

        path,
        referer: referer ?? null,
        original_referrer: inputs.originalReferrer ?? null,

        user_agent: userAgent ?? null,
        accept_language: acceptLanguage ?? null,

        // Cloudflare's edge-derived country is authoritative when present;
        // the local GeoIP lookup covers direct-to-origin and dev traffic.
        country,
        device: getDeviceCategory(userAgent),
        bot_class: ruled.botClass,

        utm_source: utm.source ?? null,
        utm_medium: utm.medium ?? null,
        utm_campaign: utm.campaign ?? null,
        utm_term: utm.term ?? null,
        utm_content: utm.content ?? null,

        sec_ch_ua: secChUa ?? null,
        sec_ch_ua_mobile: parseSecChUaMobile(secChUaMobile),
        sec_ch_ua_platform: secChUaPlatform ?? null,
        sec_fetch_dest: secFetchDest ?? null,
        sec_fetch_mode: secFetchMode ?? null,
        sec_fetch_site: secFetchSite ?? null,

        cf_ray: cfRay ?? null,
        cf_ipcountry: cfIpCountry,

        ip_hash: ipHash,
        subnet_hash: getSubnetHash(clientIP),

        // Classified at write time so channel is a stored dimension every
        // consumer shares. Bootstrap rows only: they carry the true external
        // attribution signal. A `page` row's Referer is this site's own
        // origin after any internal navigation and would classify as
        // 'referral' on every row — storing NULL instead keeps the column
        // meaningful under a bare GROUP BY with no event_type filter.
        channel: eventType === 'bootstrap'
            ? classifyChannel({
                refererDomain: refererDomainFromUrl(referer ?? null),
                utmMedium: utm.medium ?? null,
                utmSource: utm.source ?? null,
                clickId: inputs.clickId ?? null,
                sourceApp
            })
            : null,

        asn,
        source_app: sourceApp,
        bot_rule: ruled.botRule,
        cf_region: cfRegion
    };
}

/**
 * Largest value an autonomous system number can take. ASNs are 32-bit
 * unsigned integers (RFC 6793), which is also the `UInt32` column's range.
 */
const MAX_ASN = 4_294_967_295;

/**
 * Parse text into a storable autonomous system number.
 *
 * Used on the {@link ASN_HEADER} value at ingestion and on the per-event AI
 * tool's `asn` filter, so both accept exactly the same values. The header is
 * text on the wire, and a request that bypassed Cloudflare can carry anything
 * in it, so only a plain decimal integer inside the 32-bit range is accepted.
 * Zero is rejected too: AS0 is reserved (RFC 7607) and is what a lookup
 * returns for an address it could not place, so storing it would present
 * "unknown network" as a real one.
 *
 * @param value - Raw text, or undefined when there is none.
 * @returns The ASN as a number, or `null` for absent, malformed, zero, or
 *          out-of-range input.
 */
export function parseAsn(value: string | undefined): number | null {
    let asn: number | null = null;
    const trimmed = value?.trim();
    if (trimmed && /^\d{1,10}$/.test(trimmed)) {
        const parsed = Number(trimmed);
        if (parsed > 0 && parsed <= MAX_ASN) {
            asn = parsed;
        }
    }
    return asn;
}

/**
 * Read the request's ASN from the {@link ASN_HEADER} header, but only when the
 * request carries `CF-Ray`. Cloudflare overwrites any client-sent value of the
 * header, so it means something only on a hop Cloudflare attested; without
 * `CF-Ray` a direct-to-origin caller could send any number. Shared by event
 * ingestion and redirect-hit ingestion so both apply the same rule, including
 * the bot rules' network conditions that depend on it.
 *
 * @param headers - The request headers, as Express exposes them.
 * @returns The ASN, or `null` when the hop is not attested or the value is unusable.
 */
export function readCloudflareAsn(headers: Request['headers']): number | null {
    const cfRay = readSingleHeader(headers['cf-ray']);
    return cfRay ? parseAsn(readSingleHeader(headers[ASN_HEADER])) : null;
}

/**
 * Decide whether a two-letter code is one the traffic store can actually hold.
 *
 * Cloudflare emits `XX` (unknown) and `T1` (Tor) beside real country codes, and
 * ingestion drops both, so no stored row ever carries them. A reader that
 * accepted one would run a query guaranteed to match nothing and present the
 * empty result as a genuine zero, which is why the ingest path and the query
 * path share this one test instead of each writing their own copy.
 *
 * @param value - Candidate code, already trimmed and uppercased by the caller,
 *                since both call sites normalize before they validate.
 * @returns True when the code is two letters and not one of the sentinels.
 */
export function isStorableCountryCode(value: string): boolean {
    return /^[A-Z]{2}$/.test(value) && value !== 'XX' && value !== 'T1';
}

/**
 * Express normalizes most headers to a single string but allows arrays
 * for ones that can repeat (e.g. `Set-Cookie`). For our forwarded set we
 * only care about the first occurrence; coercing the array form here
 * keeps the call site free of `Array.isArray` checks.
 */
function readSingleHeader(value: string | string[] | undefined): string | undefined {
    if (Array.isArray(value)) {
        return value[0];
    }
    return value;
}

/**
 * Parse `Sec-CH-UA-Mobile` (`"?0"` / `"?1"`) into the 0/1 a ClickHouse `Nullable(UInt8)`
 * column expects; anything else is null so a malformed header cannot poison the row.
 */
function parseSecChUaMobile(value: string | undefined): number | null {
    if (value === '?1') return 1;
    if (value === '?0') return 0;
    return null;
}

/**
 * Wire-format row returned by ClickHouse. `timestamp` arrives as a UTC
 * `DateTime64(3)` string in `YYYY-MM-DD HH:MM:SS.mmm` form (ClickHouse's
 * native format under `JSONEachRow`); everything else lines up with
 * `ITrafficEvent` directly.
 */
interface TrafficEventRow extends Omit<ITrafficEvent, 'timestamp' | 'bot_rule' | 'cf_region'> {
    timestamp: string;
    bot_rule?: string | null;
    cf_region?: string | null;
}

/**
 * Convert a ClickHouse native `DateTime64(3)` string to an ISO-8601 UTC string.
 *
 * Aggregate reads (`min`/`max`/`argMin` over `timestamp`) return the column's
 * native `YYYY-MM-DD HH:MM:SS.mmm` form with no zone suffix. The frontend's
 * `new Date(value)` parses that space-separated, suffix-less form as *local*
 * time, shifting every value by the viewer's UTC offset and skewing relative
 * ages — west-of-UTC offsets push recent rows into the future, which renders
 * as "just now" indefinitely. Emitting ISO-8601 with the `Z` suffix keeps the
 * wire value unambiguously UTC so the client parses it correctly.
 */
function clickHouseDateToIso(value: string): string {
    const date = parseClickHouseDateTime64Utc(value);
    return Number.isNaN(date.getTime()) ? value : date.toISOString();
}

/**
 * Convert an `ITrafficEvent` into the shape ClickHouse expects on insert.
 * `timestamp` becomes a UTC `DateTime64(3)` string in ClickHouse's native
 * form so inserts succeed under the default `date_time_input_format=basic`.
 *
 * Exported so migration 011 (Phase 6 backfill) can build synthetic events
 * from `IUserDocument.activity.origin` and feed them through the same
 * wire-format pipeline as live traffic. Internal callers (`recordEvent`)
 * use it via the `serializeEvent` alias to keep the original name local
 * to this file.
 *
 * `bot_rule` and `cf_region` are left out when they are `null`, so an insert
 * names a column only when it has a value. ClickHouse fills an omitted column
 * with NULL, so the stored row is the same, and ingestion keeps working on a
 * deployment that has not yet run migration 021 or 026.
 */
export function serializeTrafficEventForClickHouse(event: ITrafficEvent): Record<string, unknown> {
    return omitNullColumns(
        { ...event, timestamp: formatClickHouseDateTime64Utc(event.timestamp) },
        ['bot_rule', 'cf_region']
    );
}

/**
 * Drop the named columns from an insert row while they are `null`.
 *
 * Used for columns that later migrations added, so a deployment that has not
 * run the migration yet still records every row that has no value for them.
 * Shared by the event and goal inserts so both treat these columns the same.
 *
 * @param row - The row about to be inserted.
 * @param columns - Columns to drop when their value is `null`.
 * @returns A copy of the row without those columns when they are `null`.
 */
function omitNullColumns(row: Record<string, unknown>, columns: readonly string[]): Record<string, unknown> {
    const result: Record<string, unknown> = { ...row };
    for (const column of columns) {
        if (result[column] === null) {
            delete result[column];
        }
    }
    return result;
}

const serializeEvent = serializeTrafficEventForClickHouse;

/**
 * Inverse of `serializeEvent`. `bot_rule` and `cf_region` are not selected by
 * the per-visitor read (it would fail before migrations 021 and 026), so they
 * are filled with `null`.
 */
function deserializeEvent(row: TrafficEventRow): ITrafficEvent {
    return {
        ...row,
        bot_rule: row.bot_rule ?? null,
        cf_region: row.cf_region ?? null,
        timestamp: parseClickHouseDateTime64Utc(row.timestamp)
    };
}

/**
 * Raw query input understood by {@link resolveAnalyticsRange}.
 *
 * The HTTP layer passes `req.query` straight in. Ported from the legacy
 * `UserService.resolveAnalyticsRange` so the traffic module owns its analytics
 * range vocabulary without depending on the soon-to-be-removed user module.
 */
export interface IAnalyticsRangeQuery {
    /** Preset window: `'24h'` | `'7d'` | `'30d'` | `'90d'`. */
    period?: string;
    /** ISO start for a custom range; both ends must be valid. */
    startDate?: string;
    /** ISO end for a custom range; both ends must be valid. */
    endDate?: string;
}

const HOURS_BY_PERIOD: Record<string, number> = {
    '24h': 24,
    '7d': 7 * 24,
    '30d': 30 * 24,
    '90d': 90 * 24
};

/**
 * Resolve a query's preset/custom window to an inclusive date range.
 *
 * A valid custom `(startDate, endDate)` pair wins; otherwise the named period
 * (default `'30d'`) is converted to a `since` offset from now. Lenient — a
 * malformed or inverted custom range falls through to the preset rather than
 * throwing, so a bad query param degrades to the default window.
 *
 * @param query - Raw `req.query`-shaped input.
 * @param defaultPeriod - Fallback preset when none is supplied.
 * @returns Inclusive analytics window.
 */
export function resolveAnalyticsRange(query: IAnalyticsRangeQuery, defaultPeriod = '30d'): IAnalyticsDateRange {
    const { startDate, endDate, period } = query;

    if (startDate && endDate) {
        const since = new Date(startDate);
        const until = new Date(endDate);
        if (!Number.isNaN(since.getTime()) && !Number.isNaN(until.getTime()) && since.getTime() <= until.getTime()) {
            return { since, until };
        }
    }

    const hours = HOURS_BY_PERIOD[period ?? defaultPeriod] ?? HOURS_BY_PERIOD[defaultPeriod] ?? 30 * 24;
    return { since: new Date(Date.now() - hours * 60 * 60 * 1000) };
}
