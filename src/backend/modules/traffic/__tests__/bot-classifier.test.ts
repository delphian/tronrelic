/// <reference types="vitest" />

/**
 * Tests for the User-Agent classifier that populates
 * `traffic_events.bot_class`.
 *
 * Each `BotClass` value gets coverage from at least two real-world UA
 * strings so a regression in any single fragment shows up. Edge cases
 * (missing UA, length-clamp, casing, isbot fallback) live in their
 * own describe block so adding new categories doesn't push them down
 * the file.
 */

import { describe, it, expect } from 'vitest';
import {
    classifyUserAgent,
    classifyTrafficRequest,
    isContradictedSearchReferrer,
    isFromForgedReferrerPageLoad
} from '../services/bot-classifier.js';
import type { IFirstTouchSnapshot } from '../services/first-touch-store.js';

describe('classifyUserAgent', () => {
    describe('search_engine', () => {
        it.each([
            ['Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)'],
            ['Mozilla/5.0 (compatible; Googlebot-Image/1.0)'],
            ['Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)'],
            ['DuckDuckBot/1.1; (+http://duckduckgo.com/duckduckbot.html)'],
            ['Mozilla/5.0 (compatible; YandexBot/3.0; +http://yandex.com/bots)'],
            ['Mozilla/5.0 (compatible; Baiduspider/2.0; +http://www.baidu.com/search/spider.html)'],
            ['Sogou web spider/4.0(+http://www.sogou.com/docs/help/webmasters.htm#07)'],
            ['Mozilla/5.0 (compatible; Applebot/0.1; +http://www.apple.com/go/applebot)'],
            // DotBot is Moz's SEO crawler (Open Site Explorer link graph).
            // Real prod sample observed 2026-04-30 in `bot_other` before
            // the rule was added — search-ranking adjacent, so search_engine.
            ['Mozilla/5.0 (compatible; DotBot/1.2; +https://opensiteexplorer.org/dotbot; help@moz.com)']
        ])('classifies %p as search_engine', (ua) => {
            expect(classifyUserAgent(ua)).toBe('search_engine');
        });
    });

    describe('ai_crawler', () => {
        it.each([
            ['Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; GPTBot/1.2; +https://openai.com/gptbot'],
            ['Mozilla/5.0 (compatible; ChatGPT-User/1.0; +https://openai.com/bot)'],
            ['Mozilla/5.0 (compatible; ClaudeBot/1.0; +claudebot@anthropic.com)'],
            ['Mozilla/5.0 (compatible; PerplexityBot/1.0; +https://docs.perplexity.ai/docs/perplexity-bot)'],
            ['CCBot/2.0 (https://commoncrawl.org/faq/)'],
            ['Mozilla/5.0 (compatible; Bytespider; spider-feedback@bytedance.com)'],
            ['anthropic-ai'],
            // Claude's on-demand fetcher and search indexer, as seen in the
            // production Nginx log (2026-11-14). Before they were listed they
            // read bot_other, hiding Anthropic from the AI crawler view.
            ['Claude-User'],
            ['Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-User/1.0; +claude-user@anthropic.com)'],
            ['Claude-SearchBot/1.0'],
            ['Perplexity-User/1.0'],
            // Real Amazonbot UA observed in prod (2026-04-30 traffic_events sample).
            // Classified as ai_crawler because Amazon documents the bot as serving
            // both Alexa and LLM training; training-crawl is the operator-meaningful
            // bucket for a TRON analytics product.
            ['Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Amazonbot/0.1; +https://developer.amazon.com/support/amazonbot)']
        ])('classifies %p as ai_crawler', (ua) => {
            expect(classifyUserAgent(ua)).toBe('ai_crawler');
        });

        it('classifies Google-Extended as ai_crawler even when UA also contains Googlebot', () => {
            // Google publishes Google-Extended as a separate opt-out token
            // for Gemini training. Some crawl variants advertise both
            // tokens in the same UA; the operator-meaningful classification
            // is "AI training crawl", not "search ranking crawl".
            const ua = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html) Google-Extended';
            expect(classifyUserAgent(ua)).toBe('ai_crawler');
        });
    });

    describe('social_unfurler', () => {
        it.each([
            ['Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)'],
            ['Twitterbot/1.0'],
            ['facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)'],
            ['LinkedInBot/1.0 (compatible; Mozilla/5.0; Apache-HttpClient +http://www.linkedin.com)'],
            ['Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)'],
            ['TelegramBot (like TwitterBot)'],
            ['WhatsApp/2.23.20.0 A'],
            // FlipboardProxy advertises a long Mozilla-prefix UA in real
            // traffic; the matching fragment is `flipboardproxy`.
            ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10.9; rv:28.0) Gecko/20100101 Firefox/28.0 (FlipboardProxy/1.1; +http://flipboard.com/browserproxy)']
        ])('classifies %p as social_unfurler', (ua) => {
            expect(classifyUserAgent(ua)).toBe('social_unfurler');
        });
    });

    describe('uptime_probe', () => {
        it.each([
            ['Mozilla/5.0 (compatible; UptimeRobot/2.0; http://www.uptimerobot.com/)'],
            ['Pingdom.com_bot_version_1.4_(http://www.pingdom.com/)'],
            ['Mozilla/5.0 (compatible; StatusCake)'],
            ['Better Uptime Bot Manifold/1.0 (https://betteruptime.com)'],
            ['Datadog Agent/7.0']
        ])('classifies %p as uptime_probe', (ua) => {
            expect(classifyUserAgent(ua)).toBe('uptime_probe');
        });
    });

    describe('human', () => {
        it.each([
            ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'],
            ['Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15'],
            ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'],
            ['Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0']
        ])('classifies %p as human', (ua) => {
            expect(classifyUserAgent(ua)).toBe('human');
        });
    });

    describe('bot_other (isbot fallback and missing UA)', () => {
        it('classifies a generic crawler UA as bot_other', () => {
            // Some random crawler `isbot` knows about but we don't track
            // explicitly. Picking one with no overlap with the explicit
            // categories so the test stays stable as new fragments land.
            expect(classifyUserAgent('AhrefsBot/7.0 (+http://ahrefs.com/robot/)')).toBe('bot_other');
        });

        it('classifies python-requests as bot_other', () => {
            expect(classifyUserAgent('python-requests/2.31.0')).toBe('bot_other');
        });

        it('returns bot_other for null UA', () => {
            expect(classifyUserAgent(null)).toBe('bot_other');
        });

        it('returns bot_other for undefined UA', () => {
            expect(classifyUserAgent(undefined)).toBe('bot_other');
        });

        it('returns bot_other for empty string UA', () => {
            expect(classifyUserAgent('')).toBe('bot_other');
        });
    });

    describe('robustness', () => {
        it('matches case-insensitively', () => {
            expect(classifyUserAgent('GOOGLEBOT/2.1')).toBe('search_engine');
            expect(classifyUserAgent('GptBot/1.0')).toBe('ai_crawler');
        });

        it('handles UA strings longer than the 500-char cap without throwing', () => {
            // Pad past the cap with garbage that doesn't match any rule;
            // the prefix carries the matching fragment.
            const ua = 'Twitterbot/1.0' + ' '.repeat(600) + 'Googlebot';
            expect(classifyUserAgent(ua)).toBe('social_unfurler');
        });

        it('returns the first explicit-rule match when a UA contains multiple fragments', () => {
            // ai_crawler runs before search_engine in the rule order,
            // so a UA containing both `googlebot` and `gptbot` resolves
            // to ai_crawler. This documents the ordering choice.
            expect(classifyUserAgent('GPTBot/1.0 Googlebot/2.1')).toBe('ai_crawler');
        });
    });
});

describe('classifyTrafficRequest', () => {
    /** Realistic browser UA scanners commonly present. */
    const CHROME_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

    describe('scanner via probe paths', () => {
        it.each([
            ['/.env'],
            ['/app/.env'],
            ['/wp-login.php'],
            ['/wp'],
            ['/cms/configuration.php'],
            ['/..%c0%af..%c0%afvar/www/.git/config'],
            ['/..%ef%bc%8f..%ef%bc%8f.aws/credentials'],
            ['/%252e%252e/var/www/html/configuration.php'],
            ['/..%ef%bc%8fetc/apache2/apache2.conf'],
            ['/.:/WEB-INF/classes/application.properties']
        ])('classifies probe path %s as scanner despite a browser UA', (path) => {
            expect(classifyTrafficRequest({
                userAgent: CHROME_UA,
                path,
                referer: null,
                secFetchSite: null
            })).toBe('scanner');
        });

        it('does not flag legitimate app paths', () => {
            expect(classifyTrafficRequest({
                userAgent: CHROME_UA,
                path: '/markets/energy',
                referer: null,
                secFetchSite: null
            })).toBe('human');
        });

        it('does not flag paths that merely contain "wp" outside a probe pattern', () => {
            // '/wp-' and the exact segment '/wp' are probes; ordinary content
            // slugs embedding "wp" (here inside "newport") must pass.
            expect(classifyTrafficRequest({
                userAgent: CHROME_UA,
                path: '/blog/newport-energy-review',
                referer: null,
                secFetchSite: null
            })).toBe('human');
        });
    });

    describe('scanner via spoofed search referrer', () => {
        it('flags a google.com referrer with no Sec-Fetch-Site header (curl-style)', () => {
            expect(classifyTrafficRequest({
                userAgent: CHROME_UA,
                path: '/',
                referer: 'https://www.google.com/',
                secFetchSite: null
            })).toBe('scanner');
        });

        // The real-world spoof: bots forge a google.com Referer but their
        // navigation is not a cross-site click, so they send Sec-Fetch-Site:
        // none (or same-origin/same-site). A genuine search click is always
        // cross-site, so any non-cross-site value contradicts the referer.
        it('flags a google.com referrer with Sec-Fetch-Site: none', () => {
            expect(classifyTrafficRequest({
                userAgent: CHROME_UA,
                path: '/',
                referer: 'https://www.google.com/',
                secFetchSite: 'none'
            })).toBe('scanner');
        });

        it.each(['same-origin', 'same-site'])(
            'flags a google.com referrer with contradictory Sec-Fetch-Site: %s',
            (site) => {
                expect(classifyTrafficRequest({
                    userAgent: CHROME_UA,
                    path: '/',
                    referer: 'https://www.google.com/',
                    secFetchSite: site
                })).toBe('scanner');
            }
        );

        it('normalizes case and whitespace before the cross-site check', () => {
            expect(classifyTrafficRequest({
                userAgent: CHROME_UA,
                path: '/',
                referer: 'https://www.google.com/',
                secFetchSite: '  NONE '
            })).toBe('scanner');
        });

        it('accepts a genuine google.com click carrying Sec-Fetch-Site: cross-site', () => {
            expect(classifyTrafficRequest({
                userAgent: CHROME_UA,
                path: '/',
                referer: 'https://www.google.com/',
                secFetchSite: 'cross-site'
            })).toBe('human');
        });

        it('accepts cross-site regardless of header casing', () => {
            expect(classifyTrafficRequest({
                userAgent: CHROME_UA,
                path: '/',
                referer: 'https://www.google.com/',
                secFetchSite: 'Cross-Site'
            })).toBe('human');
        });

        it('does not flag non-search referrers even with a non-cross-site Sec-Fetch-Site', () => {
            expect(classifyTrafficRequest({
                userAgent: CHROME_UA,
                path: '/',
                referer: 'https://someblog.example.com/post',
                secFetchSite: 'none'
            })).toBe('human');
        });

        // Matching is on the referrer hostname, not the raw URL: an internal
        // same-origin page beacon whose path/query merely contains a search
        // token must not be mislabeled a scanner.
        it('does not flag an internal same-origin referrer whose path/query contains a search token', () => {
            expect(classifyTrafficRequest({
                userAgent: CHROME_UA,
                path: '/tools/address',
                referer: 'https://tronrelic.com/search?q=google.com',
                secFetchSite: 'same-origin'
            })).toBe('human');
        });
    });

    describe('fallthrough to UA classification', () => {
        it('still classifies honest bots by UA', () => {
            expect(classifyTrafficRequest({
                userAgent: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
                path: '/',
                referer: null,
                secFetchSite: null
            })).toBe('search_engine');
        });

        it('classifies a missing UA on a clean path as bot_other', () => {
            expect(classifyTrafficRequest({
                userAgent: null,
                path: '/',
                referer: null,
                secFetchSite: null
            })).toBe('bot_other');
        });
    });

    describe('automation flag (navigator.webdriver)', () => {
        it('downgrades a human verdict to bot_other', () => {
            expect(classifyTrafficRequest({
                userAgent: CHROME_UA,
                path: '/blog',
                referer: null,
                secFetchSite: null,
                automated: true
            })).toBe('bot_other');
        });

        it('leaves a human verdict alone when the flag is false', () => {
            expect(classifyTrafficRequest({
                userAgent: CHROME_UA,
                path: '/blog',
                referer: null,
                secFetchSite: null,
                automated: false
            })).toBe('human');
        });

        it('keeps a named UA family rather than collapsing it to bot_other', () => {
            expect(classifyTrafficRequest({
                userAgent: 'Mozilla/5.0 (compatible; GPTBot/1.2; +https://openai.com/gptbot)',
                path: '/blog',
                referer: null,
                secFetchSite: null,
                automated: true
            })).toBe('ai_crawler');
        });

        it('lets the scanner verdict win over the flag', () => {
            expect(classifyTrafficRequest({
                userAgent: CHROME_UA,
                path: '/.env',
                referer: null,
                secFetchSite: null,
                automated: true
            })).toBe('scanner');
        });
    });

    /**
     * Guards the fix for a headless fleet being counted as Google visitors: its
     * page load was labeled `scanner`, but its page report carries this site's
     * own URL as `Referer`, so the report read `human` on its own headers.
     */
    describe('page report from a forged-referrer page load', () => {
        /** The headers a page report really carries: a same-origin request from one of this site's pages. */
        const PAGE_REPORT = {
            userAgent: CHROME_UA,
            path: '/blog/some-post',
            referer: 'https://tronrelic.com/blog/some-post',
            secFetchSite: 'same-origin'
        };

        it('labels the report scanner when the caller found its page load forged the referrer', () => {
            expect(classifyTrafficRequest({ ...PAGE_REPORT, forgedReferrerPageLoad: true })).toBe('scanner');
        });

        it('leaves the report human when the signal is false or absent', () => {
            expect(classifyTrafficRequest({ ...PAGE_REPORT, forgedReferrerPageLoad: false })).toBe('human');
            expect(classifyTrafficRequest(PAGE_REPORT)).toBe('human');
        });
    });
});

describe('isContradictedSearchReferrer', () => {
    it.each(['none', 'same-origin', 'same-site', '  NONE '])(
        'is true for a search referrer with Sec-Fetch-Site: %s',
        (site) => {
            expect(isContradictedSearchReferrer('https://www.google.com/', site)).toBe(true);
        }
    );

    // The old-iPhone case: iOS before 16.4 sends no Sec-Fetch headers on a
    // real search click, so a missing header must never count as forged here.
    it.each([null, undefined, ''])('is false when the header is missing (%p)', (site) => {
        expect(isContradictedSearchReferrer('https://www.google.com/', site)).toBe(false);
    });

    it('is false for a genuine cross-site search click', () => {
        expect(isContradictedSearchReferrer('https://www.google.com/', 'Cross-Site')).toBe(false);
    });

    it('is false when the referrer is not a search engine', () => {
        expect(isContradictedSearchReferrer('https://someblog.example.com/post', 'none')).toBe(false);
        expect(isContradictedSearchReferrer('https://tronrelic.com/search?q=google.com', 'same-origin')).toBe(false);
        expect(isContradictedSearchReferrer(null, 'none')).toBe(false);
    });
});

describe('isFromForgedReferrerPageLoad', () => {
    const ADDRESS = '0123456789abcdef';

    /**
     * Build a remembered page load that forged its search referrer from
     * {@link ADDRESS}, with overrides.
     *
     * @param overrides - Fields to change for one test.
     * @returns A complete snapshot.
     */
    function pageLoad(overrides: Partial<IFirstTouchSnapshot> = {}): IFirstTouchSnapshot {
        return { asn: 7922, country: 'US', ipHash: ADDRESS, forgedSearchReferrer: true, at: 1000, ...overrides };
    }

    it('is true when the page load forged its referrer and the report comes from the same address', () => {
        expect(isFromForgedReferrerPageLoad(pageLoad(), ADDRESS)).toBe(true);
    });

    // Some page loads reach the site through Google's own network with a
    // contradicting header, and the real visitor then reports from their own
    // connection. A different address must leave that report alone.
    it('is false when the report comes from a different address', () => {
        expect(isFromForgedReferrerPageLoad(pageLoad(), 'fedcba9876543210')).toBe(false);
    });

    it('is false when the page load did not forge its referrer', () => {
        expect(isFromForgedReferrerPageLoad(pageLoad({ forgedSearchReferrer: false }), ADDRESS)).toBe(false);
    });

    it('is false when no page load is remembered', () => {
        expect(isFromForgedReferrerPageLoad(null, ADDRESS)).toBe(false);
    });

    it('is false when either address is unknown, rather than matching null to null', () => {
        expect(isFromForgedReferrerPageLoad(pageLoad({ ipHash: null }), null)).toBe(false);
        expect(isFromForgedReferrerPageLoad(pageLoad(), null)).toBe(false);
        expect(isFromForgedReferrerPageLoad(pageLoad({ ipHash: null }), ADDRESS)).toBe(false);
    });
});
