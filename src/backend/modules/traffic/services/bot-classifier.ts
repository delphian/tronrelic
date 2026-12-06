/**
 * Bot classifier for ClickHouse `traffic_events.bot_class`.
 *
 * Hybrid approach: `isbot` provides the boolean spine (handles the long
 * tail of generic crawlers and stays current as new bots emerge), and
 * a small explicit rule set on top maps the few User-Agent families we
 * actually want to chart in the Phase 5 admin UI to a stable enum.
 *
 * ## Why a hybrid
 *
 * Pure `isbot` would tell us "47% of traffic is bots" — useless for an
 * analytics dashboard. Pure regex would rot, since maintaining a
 * comprehensive UA database is a full-time job and we'd still miss the
 * long tail. The hybrid keeps the maintained library for breadth and
 * adds explicit rules only for the categories whose rate of change
 * matters to a TRON analytics product (search reach, AI training, link
 * unfurls, monitoring).
 *
 * ## Categories
 *
 * - `human` — `isbot` returns false (the default for real visitors).
 * - `search_engine` — Googlebot, Bingbot, DuckDuckBot, Yandex, Baidu,
 *   Sogou, Naver, Applebot. Drives organic SEO surface area.
 * - `ai_crawler` — GPTBot, ClaudeBot, PerplexityBot, Google-Extended,
 *   CCBot, anthropic-ai. The fastest-growing class in 2026 and the one
 *   most analytically interesting (training-set ingestion).
 * - `social_unfurler` — Slackbot, Twitterbot, facebookexternalhit,
 *   LinkedInBot, Discordbot, TelegramBot, WhatsApp. First-touch link
 *   previews; correlates with social distribution velocity.
 * - `uptime_probe` — UptimeRobot, Pingdom, StatusCake, BetterUptime,
 *   New Relic synthetics. Synthetic monitoring; high cardinality with
 *   low analytic value, broken out so dashboards can subtract it.
 * - `scanner` — vulnerability probes identified by *request* signals
 *   rather than the UA (scanners lie in the UA): probe paths like
 *   `/.env` / `/wp-login.php` / encoded path traversal, or a spoofed
 *   search-engine `Referer` whose `Sec-Fetch-Site` is not `cross-site`.
 *   A page report inherits the label from its own page load when that
 *   page load's header contradicted the referrer and both came from the
 *   same address. Assigned by `classifyTrafficRequest`, never by the
 *   UA-only classifier.
 * - `bot_other` — `isbot` returned true but no explicit rule matched, or the
 *   page beacon reported `navigator.webdriver` on an otherwise human-looking
 *   request. Captures the long tail without forcing it into a misleading
 *   family. Headless fleets that hide both signals are labeled afterwards by
 *   the operator's bot rules (`bot-rule-matcher.ts`), not here.
 *
 * Keep the enum small. Industry consensus across analytics platforms
 * (Plausible, Fathom, Cloudflare Web Analytics) lands in this 5-6
 * category range — beyond that dashboards become illegible and the
 * classifier drifts toward fingerprinting.
 *
 * ## Design constraints
 *
 * - **Server-side, write-time.** Classification runs once per row inside
 *   `buildTrafficEvent`. Never compute on read; ClickHouse can't run
 *   `isbot` and we don't want a UDF.
 * - **Family-level, not version-level.** Store `search_engine`, not
 *   `googlebot-mobile-image`. Drilldowns happen via the raw
 *   `user_agent` column, kept on every row for exactly this reason.
 * - **Order matters.** The explicit rules run before the `isbot`
 *   fallback so a UA that matches both an explicit family and the
 *   library's bot list gets the more specific label.
 * - **AI-crawler rules run before search-engine rules.** Google-Extended
 *   includes the substring `googlebot` in some UA strings; it must be
 *   tagged `ai_crawler` first, since the operator-distinguishing
 *   intent (training-data ingest vs search ranking) is what the
 *   dashboard cares about.
 * - **No ReDoS surface.** All matching uses `String.prototype.includes`
 *   on a lowercased, length-clamped UA. No user-controlled regex.
 */

import { isbot } from 'isbot';
import { refererDomainFromUrl } from './channel-classifier.js';
import type { IFirstTouchSnapshot } from './first-touch-store.js';

/**
 * Closed enum written to `traffic_events.bot_class`.
 *
 * Stored as `LowCardinality(Nullable(String))`. `null` means "not yet
 * classified" — pre-classifier rows from Phases 0-4 keep that value
 * forever (forward-only by project convention; no backfill planned).
 */
export type BotClass =
    | 'human'
    | 'search_engine'
    | 'ai_crawler'
    | 'social_unfurler'
    | 'uptime_probe'
    | 'scanner'
    | 'bot_other';

/**
 * UA fragments per explicit category, lowercased. Match is `includes`,
 * so partial matches are intentional (e.g. `'googlebot'` covers
 * `Googlebot`, `Googlebot-Image`, `Googlebot-Mobile`).
 *
 * Rule list iterates in declaration order. `ai_crawler` precedes
 * `search_engine` because Google-Extended advertises itself with a
 * UA that contains both `Googlebot` and `Google-Extended`; tagging
 * it as `ai_crawler` matches operator intent (Gemini training crawl
 * vs search-ranking crawl) and is what the Phase 5 dashboard will
 * surface as a distinct category.
 */
const RULES: ReadonlyArray<{ class: BotClass; fragments: readonly string[] }> = [
    {
        class: 'ai_crawler',
        fragments: [
            'gptbot',
            'chatgpt-user',
            'oai-searchbot',
            'claudebot',
            'claude-web',
            // Claude fetching a page for a chat, and Claude's search index.
            // Without these they fall through to the generic `bot_other`
            // bucket and Anthropic's traffic is missing from the AI view.
            'claude-user',
            'claude-searchbot',
            'anthropic-ai',
            'perplexitybot',
            'perplexity-user',
            'google-extended',
            'ccbot',
            'bytespider',
            'cohere-ai',
            'meta-externalagent',
            // Amazonbot powers both Alexa search and Amazon's LLM training
            // pipeline. Classify as `ai_crawler` because the training-crawl
            // intent is the analytically interesting one; the dashboard
            // surfaces AI ingestion as its own bucket.
            'amazonbot'
        ]
    },
    {
        class: 'search_engine',
        fragments: [
            'googlebot',
            'bingbot',
            'duckduckbot',
            'yandexbot',
            'yandex.com/bots',
            'baiduspider',
            'sogou web spider',
            'naverbot',
            'yeti',
            'applebot',
            'petalbot',
            'seznambot',
            'mojeekbot',
            // Moz's SEO crawler (DotBot/1.x). Drives the link graph behind
            // Moz/Open Site Explorer rankings — search-ranking adjacent.
            'dotbot'
        ]
    },
    {
        class: 'social_unfurler',
        fragments: [
            'slackbot',
            'slack-imgproxy',
            'twitterbot',
            'facebookexternalhit',
            'facebookcatalog',
            'linkedinbot',
            'discordbot',
            'telegrambot',
            'whatsapp',
            'pinterestbot',
            'redditbot',
            'embedly',
            'skypeuripreview',
            // Flipboard's link unfurler. Same role as Twitterbot/Slackbot
            // for Flipboard "boards" sharing.
            'flipboardproxy'
        ]
    },
    {
        class: 'uptime_probe',
        fragments: [
            'uptimerobot',
            'pingdom',
            'statuscake',
            'betteruptime',
            'better-uptime',
            'newrelicpinger',
            'datadog',
            'site24x7',
            'hetrixtools',
            'updown.io'
        ]
    }
];

/**
 * Cap UA length before lowercasing/matching. Real browsers stay under
 * ~250 chars; anything longer is either misconfigured or hostile, and
 * we don't want pathological inputs driving CPU on the request path.
 * Matches `getDeviceCategory`'s 500-char cap pattern.
 */
const MAX_UA_LENGTH = 500;

/**
 * Cap for the other request-signal inputs (path, referrer) before
 * lowercasing/matching. Same rationale as `MAX_UA_LENGTH` — bound CPU on
 * hostile inputs in the request path — but a separate constant so scanner
 * detection is not silently retuned by a future UA-specific change.
 */
const MAX_SIGNAL_LENGTH = 500;

/**
 * Classify a User-Agent header value into one of the six `BotClass`
 * buckets.
 *
 * `null` / `undefined` / empty string is treated as `bot_other` rather
 * than `human` — a request without a UA in 2026 is overwhelmingly
 * non-browser traffic (curl scripts, hand-rolled HTTP clients, broken
 * proxies). Calling it `human` would inflate human metrics with the
 * exact noise this column exists to filter out.
 *
 * @param userAgent - Raw `User-Agent` header value, or null/undefined.
 * @returns One of the six `BotClass` enum values. Never null.
 */
export function classifyUserAgent(userAgent: string | null | undefined): BotClass {
    if (!userAgent) {
        return 'bot_other';
    }

    const ua = userAgent.slice(0, MAX_UA_LENGTH).toLowerCase();

    for (const rule of RULES) {
        for (const fragment of rule.fragments) {
            if (ua.includes(fragment)) {
                return rule.class;
            }
        }
    }

    if (isbot(ua)) {
        return 'bot_other';
    }

    return 'human';
}

/**
 * Request-level signals available only at the traffic-event write site.
 * The UA alone cannot expose a scanner that fakes a browser UA — but the
 * requested path and the referrer/Sec-Fetch consistency can.
 */
export interface ITrafficRequestSignals {
    /** Raw `User-Agent` header value, or null/undefined. */
    userAgent: string | null | undefined;
    /** Sanitized landing path (query/hash already stripped). */
    path: string | null | undefined;
    /** Raw `Referer` header value, or null/undefined. */
    referer: string | null | undefined;
    /** Raw `Sec-Fetch-Site` header value, or null/undefined. */
    secFetchSite: string | null | undefined;
    /**
     * True when the page beacon reported `navigator.webdriver === true`, the
     * flag a browser sets while WebDriver, Puppeteer, or Playwright controls
     * it. Absent on `bootstrap` rows, which are recorded server-side before
     * any script runs.
     */
    automated?: boolean;
    /**
     * True when this page report comes from a browser whose own page load
     * forged its search referrer, as decided by
     * {@link isFromForgedReferrerPageLoad}. A page report cannot show the
     * forgery itself, because its `Referer` is this site's own URL. Absent on
     * `bootstrap` rows, which are judged by their own headers.
     */
    forgedReferrerPageLoad?: boolean;
}

/**
 * Lowercased path fragments that identify vulnerability probes. TronRelic
 * serves none of these — no PHP, no WordPress, no exposed dotfiles — so a
 * request for any of them is a scanner by definition, regardless of how
 * browser-like its UA looks. Match is `includes` on the lowercased path.
 */
const SCANNER_PATH_FRAGMENTS: readonly string[] = [
    '/.env',
    '/.git',
    '/.aws',
    '/.ssh',
    '/.docker',
    '/.vscode',
    '/wp-',
    '/wordpress',
    '/xmlrpc',
    '/phpmyadmin',
    '/phpinfo',
    '.php',
    '.asp',
    '.jsp',
    '/web-inf',
    '/etc/passwd',
    '/etc/apache2',
    '/var/www',
    '.aws/credentials',
    'application.properties',
    '/cgi-bin',
    '/actuator',
    '/owa/',
    '/vendor/phpunit',
    '/wlwmanifest'
];

/**
 * Exact-path probes (matched against the whole lowercased path, optionally
 * with a trailing slash) that are too short to safely `includes`-match —
 * `/wp` as a fragment would also hit legitimate slugs containing "wp".
 */
const SCANNER_EXACT_PATHS: ReadonlySet<string> = new Set([
    '/wp',
    '/cms',
    '/backup',
    '/old',
    '/config'
]);

/**
 * Path-traversal / encoding-evasion markers, checked against the *raw*
 * (pre-decode) lowercased path. `../` never appears in a legitimate
 * TronRelic route, and the encoded forms (`%2e%2e`, overlong UTF-8
 * `%c0%af`, fullwidth-solidus `%ef%bc%8f`) exist solely to slip
 * traversal past WAF pattern matching.
 */
const TRAVERSAL_FRAGMENTS: readonly string[] = [
    '../',
    '..%2f',
    '%2e%2e',
    '%252e',
    '%c0%af',
    '%ef%bc%8f'
];

/**
 * Search-engine referrer hosts scanners spoof to masquerade as organic
 * traffic. Matched against the parsed referrer *hostname* (not the raw URL)
 * with an end-anchored domain regex mirroring `channel-classifier.ts`'s
 * `SEARCH_DOMAINS`, so a search token that merely appears in an internal URL's
 * path or query — e.g. a same-origin `page` beacon whose Referer is
 * `/search?q=google.com` — is not mistaken for a search-engine origin.
 * `google`/`yahoo`/`yandex` accept country TLDs (`google.de`, `google.co.uk`);
 * the `(^|\.)` prefix admits subdomains (`www.google.com`).
 */
const SPOOF_TARGET_HOST_REGEX = /(^|\.)((google|yahoo|yandex)\.[a-z]{2,3}(\.[a-z]{2})?|bing\.com|duckduckgo\.com|baidu\.com)$/;

/**
 * True when the requested path pattern-matches a vulnerability probe.
 *
 * @param path - Sanitized landing path (may still carry encoded traversal).
 * @returns True for probe paths (dotfiles, CMS probes, traversal encodings).
 */
function isScannerPath(path: string | null | undefined): boolean {
    let hit = false;
    if (path) {
        const p = path.slice(0, MAX_SIGNAL_LENGTH).toLowerCase();
        const exact = p.endsWith('/') && p.length > 1 ? p.slice(0, -1) : p;
        hit =
            SCANNER_EXACT_PATHS.has(exact) ||
            SCANNER_PATH_FRAGMENTS.some(fragment => p.includes(fragment)) ||
            TRAVERSAL_FRAGMENTS.some(fragment => p.includes(fragment));
    }
    return hit;
}

/**
 * True when the `Referer` claims a search-engine origin but the request's
 * `Sec-Fetch-Site` is anything other than `cross-site`. A genuine search
 * click-through is a cross-site navigation, and browsers set `Sec-Fetch-Site`
 * themselves (it is a forbidden header — page scripts cannot forge it), so
 * Chromium including Android WebView in-app browsers has sent `cross-site` on
 * real click-throughs since 2019 and WebKit since iOS 16.4 (2023). Spoofing
 * bots forge `Referer: https://www.google.com/` to masquerade as organic
 * traffic — and because Chrome's default `strict-origin-when-cross-origin`
 * policy makes even real clicks send a bare origin referer, the Referer alone
 * cannot distinguish them. The fetch metadata gives them away: a scripted
 * client sends no Sec-Fetch header at all (curl-style) or `Sec-Fetch-Site:
 * none` — a user-initiated navigation with no originating document, which
 * cannot coexist with a real cross-site referrer. We therefore treat a
 * search-engine referer whose `Sec-Fetch-Site` is any non-`cross-site` value
 * (absent, `none`, `same-origin`, `same-site`) as forged. Gated on
 * search-engine referrers specifically (the domains scanners actually spoof)
 * so a legacy browser arriving cross-site from an arbitrary site is untouched.
 * Accepted residual: a pre-16.4 iOS browser arriving from a real search click
 * (which sends no Sec-Fetch header) is mislabeled — the cost is one
 * first-touch analytics label. Its `page` events still classify as human,
 * because only a header that is present and contradicts the referrer is
 * carried to them; see {@link isContradictedSearchReferrer}.
 *
 * @param referer - Raw `Referer` header value.
 * @param secFetchSite - Raw `Sec-Fetch-Site` header value.
 * @returns True when the referrer is a spoof-target domain and Sec-Fetch-Site is not `cross-site`.
 */
function isSpoofedSearchReferrer(
    referer: string | null | undefined,
    secFetchSite: string | null | undefined
): boolean {
    return normalizeFetchSite(secFetchSite) !== 'cross-site' && isSearchEngineReferer(referer);
}

/**
 * Put a `Sec-Fetch-Site` value in one form, so both referrer checks compare
 * the same string and treat a missing header as the empty string.
 */
function normalizeFetchSite(secFetchSite: string | null | undefined): string {
    return secFetchSite ? secFetchSite.trim().toLowerCase() : '';
}

/**
 * True when the `Referer` names one of the search engines scanners pretend to
 * arrive from. Both referrer checks share it so they always agree on which
 * referrers are worth testing.
 */
function isSearchEngineReferer(referer: string | null | undefined): boolean {
    const host = referer ? refererDomainFromUrl(referer) : null;
    return host !== null && SPOOF_TARGET_HOST_REGEX.test(host);
}

/**
 * True when a page load named a search engine as its referrer while its own
 * `Sec-Fetch-Site` header said the navigation was not a cross-site click.
 *
 * This is the narrower half of {@link isSpoofedSearchReferrer}. That check
 * also flags a page load with no `Sec-Fetch-Site` header at all, which a
 * script produces but so does an iPhone older than iOS 16.4 on a real search
 * click. A header that is present and wrong cannot come from such a browser,
 * so this is the only result safe to carry from a page load to the page
 * reports that follow it. The controller stores it in the page-load memory
 * (`IFirstTouchSnapshot.forgedSearchReferrer`) for that purpose.
 *
 * @param referer - The page load's raw `Referer` header value.
 * @param secFetchSite - The page load's raw `Sec-Fetch-Site` header value.
 * @returns True when the referrer is a search engine and the header is present with a value other than `cross-site`.
 */
export function isContradictedSearchReferrer(
    referer: string | null | undefined,
    secFetchSite: string | null | undefined
): boolean {
    const site = normalizeFetchSite(secFetchSite);
    return site !== '' && site !== 'cross-site' && isSearchEngineReferer(referer);
}

/**
 * Decide whether a page report comes from the browser whose page load forged
 * its search referrer.
 *
 * A headless fleet that forges `Referer: https://www.google.com/` is caught on
 * its page load, but the JavaScript report it sends next carries this site's
 * own URL as `Referer` and looks clean. Visitor and traffic-source figures are
 * built from page reports, so without this the fleet is counted as people
 * arriving from Google.
 *
 * Both conditions are required:
 *
 * - The page load's header was present and contradicted the referrer
 *   ({@link isContradictedSearchReferrer}). A page load with no header is
 *   never carried over, so an old iPhone's page reports stay `human`.
 * - The report arrives from the same address as the page load. Do not drop
 *   this condition. Some page loads reach the site through Google's own
 *   network (AS15169) carrying `Sec-Fetch-Site: none` and a Google referrer,
 *   and the visitor's browser then reports from the visitor's own connection.
 *   Those are real people, so a different address must leave the report
 *   `human`. A fleet that loads the page and reports from one machine has the
 *   same address on both. This is the opposite of the bot rules'
 *   `networkMismatch` condition, which covers fleets that split the two.
 *
 * @param pageLoad - The same cookie's remembered page load, or null when none is held.
 * @param ipHash - Keyed hash of the address the page report arrived from, the value stored as `ip_hash`.
 * @returns True when the page report should inherit the page load's `scanner` label.
 */
export function isFromForgedReferrerPageLoad(
    pageLoad: IFirstTouchSnapshot | null,
    ipHash: string | null
): boolean {
    return pageLoad !== null
        && pageLoad.forgedSearchReferrer
        && ipHash !== null
        && pageLoad.ipHash === ipHash;
}

/**
 * Classify a traffic event using the full request context. Scanner
 * heuristics (probe paths, spoofed search referrers) run first because
 * scanners deliberately defeat UA-based classification with fake browser
 * UAs; everything that isn't a scanner falls through to the UA-only
 * {@link classifyUserAgent} pipeline.
 *
 * A page report is also a scanner when the caller found that its own page
 * load forged a search referrer (`forgedReferrerPageLoad`). The report's own
 * headers cannot show that, because its `Referer` is this site's URL.
 *
 * A headless browser fleet runs JavaScript and sends a stock browser UA, so
 * it passes both checks above and would be counted as a visitor. The beacon
 * reporting the automation flag downgrades such a `human` verdict to
 * `bot_other`. A UA that already matched a named family keeps that family,
 * since it is the more specific label. The flag only ever moves a row toward
 * "bot"; it comes from the request body and anyone can leave it out, so its
 * absence proves nothing. Fleets that hide it are left to the operator's bot
 * rules, which the caller applies to a `human` verdict afterwards.
 *
 * @param signals - Request-level signals collected at the write site.
 * @returns One of the seven `BotClass` enum values. Never null.
 */
export function classifyTrafficRequest(signals: ITrafficRequestSignals): BotClass {
    let result: BotClass;
    if (
        isScannerPath(signals.path) ||
        isSpoofedSearchReferrer(signals.referer, signals.secFetchSite) ||
        signals.forgedReferrerPageLoad === true
    ) {
        result = 'scanner';
    } else {
        result = classifyUserAgent(signals.userAgent);
        if (result === 'human' && signals.automated === true) {
            result = 'bot_other';
        }
    }
    return result;
}
