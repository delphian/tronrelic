/**
 * @fileoverview Tests for the shared path helpers in `@/types` that the Next.js
 * middleware and the backend both rely on. If these disagree with what an
 * administrator expects, a route shows as published on the admin page while
 * visitors get a 404, so the edge cases are pinned here.
 */

import { describe, it, expect } from 'vitest';
import type { ILocalizationPublicConfig } from '@/types';
import {
    canNavigateInPage,
    findPublishedLanguages,
    interpolateTranslation,
    isOnSitePath,
    isValidRoutePattern,
    localizeHref,
    localizeHtmlLinks,
    localizePath,
    localizeSiteHref,
    matchRoutePattern,
    resolveLocalizedPath
} from '@/types';
import { isInternalServiceRequest } from '../api/isInternalServiceRequest.js';

/** A snapshot with Chinese live on two routes and Russian live on one. */
const CONFIG: ILocalizationPublicConfig = {
    defaultLanguage: 'en',
    languages: [
        { code: 'ru', name: 'Russian', nativeName: 'Русский', direction: 'ltr', flag: 'RU' },
        { code: 'zh', name: 'Chinese', nativeName: '中文', direction: 'ltr', flag: 'CN' }
    ],
    routes: [
        { pattern: '/', languages: ['zh'] },
        { pattern: '/markets', languages: ['zh', 'ru'] },
        { pattern: '/blog/*', languages: ['zh'] }
    ]
};

describe('matchRoutePattern', () => {
    it('matches literal paths exactly, ignoring a trailing slash', () => {
        expect(matchRoutePattern('/markets', '/markets')).toBe(true);
        expect(matchRoutePattern('/markets', '/markets/')).toBe(true);
        expect(matchRoutePattern('/markets', '/markets/btc')).toBe(false);
        expect(matchRoutePattern('/', '/')).toBe(true);
        expect(matchRoutePattern('/', '/markets')).toBe(false);
    });

    it('matches one segment for :name and one or more for a final *', () => {
        expect(matchRoutePattern('/address/:address', '/address/T123')).toBe(true);
        expect(matchRoutePattern('/address/:address', '/address')).toBe(false);
        expect(matchRoutePattern('/address/:address', '/address/T123/tx')).toBe(false);
        expect(matchRoutePattern('/blog/*', '/blog/post')).toBe(true);
        expect(matchRoutePattern('/blog/*', '/blog/2026/post')).toBe(true);
        // The index page is usually different text, so it is published separately.
        expect(matchRoutePattern('/blog/*', '/blog')).toBe(false);
    });
});

describe('isValidRoutePattern', () => {
    it('accepts the documented syntax and refuses anything that could never match', () => {
        for (const pattern of ['/', '/markets', '/blog/*', '/address/:address', '/tools/energy-estimator']) {
            expect(isValidRoutePattern(pattern)).toBe(true);
        }
        for (const pattern of ['markets', '/a//b', '/blog/*/more', '/a?b=1', '/a#x', '/a b', '/:bad-name']) {
            expect(isValidRoutePattern(pattern)).toBe(false);
        }
    });
});

describe('localizePath', () => {
    it('leaves English paths alone and prefixes every other language', () => {
        expect(localizePath('/markets', 'en')).toBe('/markets');
        expect(localizePath('/markets', 'zh')).toBe('/zh/markets');
        expect(localizePath('/', 'zh')).toBe('/zh');
    });
});

describe('localizeHref', () => {
    it('prefixes an on-site link only when its target is live in the page language', () => {
        expect(localizeHref('/markets', 'zh', CONFIG)).toBe('/zh/markets');
        expect(localizeHref('/markets', 'ru', CONFIG)).toBe('/ru/markets');
        expect(localizeHref('/', 'zh', CONFIG)).toBe('/zh');
        // Not published in Russian, so a prefixed link would 404.
        expect(localizeHref('/blog/post', 'ru', CONFIG)).toBe('/blog/post');
        expect(localizeHref('/about', 'zh', CONFIG)).toBe('/about');
    });

    it('keeps a query string or fragment after the localized path', () => {
        expect(localizeHref('/markets?sort=price', 'zh', CONFIG)).toBe('/zh/markets?sort=price');
        expect(localizeHref('/markets#top', 'zh', CONFIG)).toBe('/zh/markets#top');
    });

    it('leaves English pages and links that leave the site untouched', () => {
        expect(localizeHref('/markets', 'en', CONFIG)).toBe('/markets');
        for (const href of ['https://example.com/markets', '//example.com/markets', '/\\example.com', 'mailto:a@b.c']) {
            expect(localizeHref(href, 'zh', CONFIG)).toBe(href);
        }
    });
});

describe('localizeSiteHref', () => {
    const SITE = 'https://tronrelic.com';

    it('localizes an absolute link on this site and keeps it absolute', () => {
        expect(localizeSiteHref('https://tronrelic.com/markets', 'ru', CONFIG, SITE)).toBe('https://tronrelic.com/ru/markets');
        expect(localizeSiteHref('https://tronrelic.com/markets?sort=price#top', 'zh', CONFIG, SITE))
            .toBe('https://tronrelic.com/zh/markets?sort=price#top');
        expect(localizeSiteHref('https://tronrelic.com', 'zh', CONFIG, SITE)).toBe('https://tronrelic.com/zh');
        expect(localizeSiteHref('https://tronrelic.com/markets', 'zh', CONFIG, `${SITE}/`)).toBe('https://tronrelic.com/zh/markets');
    });

    it('treats an explicit default port as the same origin', () => {
        // A browser sends `https://tronrelic.com:443/markets` to the same page
        // as `https://tronrelic.com/markets`, while a non-default port is another site.
        expect(localizeSiteHref('https://tronrelic.com:443/markets', 'zh', CONFIG, SITE))
            .toBe('https://tronrelic.com:443/zh/markets');
        expect(localizeSiteHref('https://tronrelic.com/markets', 'zh', CONFIG, 'https://tronrelic.com:443'))
            .toBe('https://tronrelic.com/zh/markets');
        expect(localizeSiteHref('http://tronrelic.com:80/markets', 'zh', CONFIG, 'http://tronrelic.com'))
            .toBe('http://tronrelic.com:80/zh/markets');
    });

    it('localizes root-relative links the same way localizeHref does', () => {
        expect(localizeSiteHref('/markets', 'ru', CONFIG, SITE)).toBe('/ru/markets');
        expect(localizeSiteHref('/markets', 'ru', CONFIG, '')).toBe('/ru/markets');
    });

    it('leaves links to unpublished pages, other sites, and English pages as written', () => {
        expect(localizeSiteHref('https://tronrelic.com/blog/post', 'ru', CONFIG, SITE)).toBe('https://tronrelic.com/blog/post');
        expect(localizeSiteHref('https://tronrelic.com/markets', 'en', CONFIG, SITE)).toBe('https://tronrelic.com/markets');
        expect(localizeSiteHref('https://tronrelic.com/markets', 'zh', CONFIG, '')).toBe('https://tronrelic.com/markets');
        for (const href of [
            'https://tronrelic.com.example.org/markets',
            'https://tronrelic.com:8080/markets',
            'https://tronrelic.com@example.org/markets',
            'http://tronrelic.com/markets',
            'https://example.com/markets',
            'https://tronrelic.com//example.com',
            'https://tronrelic.com\\example.com',
            '#top'
        ]) {
            expect(localizeSiteHref(href, 'zh', CONFIG, SITE)).toBe(href);
        }
    });

    it('checks publication against the path a browser would request', () => {
        // Sent as `/about`, which is English only, so a `/zh` prefix read off
        // `/blog/*` would 404 a link that worked unprefixed.
        expect(localizeSiteHref('/blog/../about', 'zh', CONFIG, SITE)).toBe('/blog/../about');
        expect(localizeSiteHref('/blog/../markets', 'zh', CONFIG, SITE)).toBe('/zh/markets');
        expect(localizeSiteHref('/blog/../markets', 'ru', CONFIG, SITE)).toBe('/ru/markets');
        expect(localizeSiteHref('/blog/../markets?a=1#top', 'zh', CONFIG, SITE)).toBe('/zh/markets?a=1#top');
        expect(localizeSiteHref('/blog/..', 'zh', CONFIG, SITE)).toBe('/zh');
        expect(localizeSiteHref('https://tronrelic.com/blog/../markets', 'zh', CONFIG, SITE))
            .toBe('https://tronrelic.com/zh/markets');
    });

    it('leaves a path whose dot segments only the browser can see as written', () => {
        // The URL parser reads `%2e` as a dot, a backslash as a separator, and
        // drops tabs and newlines, so each of these is requested from a path
        // the publication check never saw. `/blog/%2e%2e/about` is sent as
        // `/about`, which is English only, so a `/zh` prefix read off
        // `/blog/*` would 404 a link that worked unprefixed.
        for (const href of [
            '/blog/%2e%2e/about',
            '/blog/%2E%2E/markets',
            '/blog/.%2e/markets',
            '/blog/..\\about',
            '/blog/.\n./markets',
            'https://tronrelic.com/blog/%2e%2e/markets'
        ]) {
            expect(localizeSiteHref(href, 'zh', CONFIG, SITE)).toBe(href);
        }
    });

    it('still localizes a path whose percent-encoding is not a dot segment', () => {
        expect(localizeSiteHref('/blog/a%2eb', 'zh', CONFIG, SITE)).toBe('/zh/blog/a%2eb');
        expect(localizeSiteHref('/blog/%E4%B8%AD', 'zh', CONFIG, SITE)).toBe('/zh/blog/%E4%B8%AD');
        // `%2f` is not decoded into a separator, so the path is judged as one segment.
        expect(localizeSiteHref('/blog/post%2findex', 'zh', CONFIG, SITE)).toBe('/zh/blog/post%2findex');
    });

    it('does not read a link that is not a path as one', () => {
        for (const href of ['mailto:a@b.c', '#top', '//example.com', '/\\example.com']) {
            expect(localizeSiteHref(href, 'zh', CONFIG, SITE)).toBe(href);
        }
    });

    it('never prefixes a link that already names a live language version', () => {
        // A catch-all route would match `/zh/markets` itself, so without the
        // check the link would become `/zh/zh/markets`.
        const catchAll: ILocalizationPublicConfig = { ...CONFIG, routes: [{ pattern: '/*', languages: ['zh'] }] };
        expect(localizeHref('/zh/markets', 'zh', catchAll)).toBe('/zh/zh/markets');
        expect(localizeSiteHref('/zh/markets', 'zh', catchAll, SITE)).toBe('/zh/markets');
        expect(localizeSiteHref('https://tronrelic.com/zh/markets', 'zh', catchAll, SITE)).toBe('https://tronrelic.com/zh/markets');
        // Resolves to `/zh/markets`, the live Chinese page.
        expect(localizeSiteHref('/blog/../zh/markets', 'zh', catchAll, SITE)).toBe('/blog/../zh/markets');
    });
});

describe('localizeHtmlLinks', () => {
    it('points every on-site link in a body at the page language where it is published', () => {
        const html = '<p><a href="https://tronrelic.com/markets">a</a> <a href="/blog/post">b</a> '
            + '<a href="/markets?a=1&#x26;b=2">c</a> <a href="https://example.com/markets">d</a></p>';
        expect(localizeHtmlLinks(html, 'ru', CONFIG, 'https://tronrelic.com')).toBe(
            '<p><a href="https://tronrelic.com/ru/markets">a</a> <a href="/blog/post">b</a> '
            + '<a href="/ru/markets?a=1&#x26;b=2">c</a> <a href="https://example.com/markets">d</a></p>'
        );
    });

    it('returns an English body unchanged', () => {
        const html = '<p><a href="/markets">a</a></p>';
        expect(localizeHtmlLinks(html, 'en', CONFIG, 'https://tronrelic.com')).toBe(html);
    });
});

describe('isOnSitePath', () => {
    it('accepts root-relative paths on this site', () => {
        for (const href of ['/', '/markets', '/zh/blog/post?x=1#top']) {
            expect(isOnSitePath(href)).toBe(true);
        }
    });

    it('rejects links that leave the site or are not paths', () => {
        for (const href of ['https://example.com/markets', '//example.com/markets', '/\\example.com', 'mailto:a@b.c', '#top', 'markets']) {
            expect(isOnSitePath(href)).toBe(false);
        }
    });
});

describe('canNavigateInPage', () => {
    it('allows in-page navigation between pages in the same language', () => {
        expect(canNavigateInPage('/blog/a', 'en', CONFIG)).toBe(true);
        expect(canNavigateInPage('/zh/blog/a', 'zh', CONFIG)).toBe(true);
        expect(canNavigateInPage('/zh/markets?sort=price#top', 'zh', CONFIG)).toBe(true);
    });

    it('requires a full page load when the link changes language', () => {
        // A link localizeHref left unprefixed on a Chinese page, because the
        // target is not published in Chinese, lands on an English page.
        expect(canNavigateInPage('/about', 'zh', CONFIG)).toBe(false);
        expect(canNavigateInPage('/zh/blog/a', 'en', CONFIG)).toBe(false);
        expect(canNavigateInPage('/ru/markets', 'zh', CONFIG)).toBe(false);
    });

    it('reads a prefix the middleware would not route as part of an English path', () => {
        // /ru/blog/a is not published in Russian, so the middleware serves it
        // as an English path; the link's language is English, not Russian.
        expect(canNavigateInPage('/ru/blog/a', 'en', CONFIG)).toBe(true);
    });

    it('requires a full page load for links that leave the site', () => {
        for (const href of ['https://example.com/blog', '//example.com/blog', 'mailto:a@b.c', '#top']) {
            expect(canNavigateInPage(href, 'en', CONFIG)).toBe(false);
        }
    });
});

describe('findPublishedLanguages', () => {
    it('lists live languages in snapshot order', () => {
        expect(findPublishedLanguages(CONFIG, '/markets')).toEqual(['ru', 'zh']);
        expect(findPublishedLanguages(CONFIG, '/blog/post')).toEqual(['zh']);
        expect(findPublishedLanguages(CONFIG, '/about')).toEqual([]);
    });
});

describe('resolveLocalizedPath', () => {
    it('treats a prefix as a language only when the page is live in it', () => {
        expect(resolveLocalizedPath('/zh/markets', CONFIG)).toEqual({ language: 'zh', path: '/markets' });
        expect(resolveLocalizedPath('/zh', CONFIG)).toEqual({ language: 'zh', path: '/' });
        expect(resolveLocalizedPath('/ru/markets', CONFIG)).toEqual({ language: 'ru', path: '/markets' });
    });

    it('falls back to an English path for unpublished routes and unknown prefixes', () => {
        // Published in zh but not ru: the whole path is an English path, which 404s.
        expect(resolveLocalizedPath('/ru/blog/post', CONFIG)).toEqual({ language: 'en', path: '/ru/blog/post' });
        // Not a configured language: a page that lives at /id/... keeps working.
        expect(resolveLocalizedPath('/id/verify', CONFIG)).toEqual({ language: 'en', path: '/id/verify' });
        // English is never prefixed.
        expect(resolveLocalizedPath('/en/markets', CONFIG)).toEqual({ language: 'en', path: '/en/markets' });
        expect(resolveLocalizedPath('/markets', CONFIG)).toEqual({ language: 'en', path: '/markets' });
    });

    it('resolves everything to English when no language is enabled', () => {
        const empty: ILocalizationPublicConfig = { defaultLanguage: 'en', languages: [], routes: [] };
        expect(resolveLocalizedPath('/zh/markets', empty)).toEqual({ language: 'en', path: '/zh/markets' });
    });
});

describe('interpolateTranslation', () => {
    it('fills known placeholders and leaves unknown ones visible', () => {
        expect(interpolateTranslation('{count} rentals by {name}', { count: 3, name: 'Ann' })).toBe('3 rentals by Ann');
        expect(interpolateTranslation('{count} rentals by {name}', { count: 3 })).toBe('3 rentals by {name}');
        expect(interpolateTranslation('No placeholders')).toBe('No placeholders');
    });
});

describe('isInternalServiceRequest', () => {
    /** Build the slice of an Express request the check reads. */
    function request(remoteAddress: string, headers: Record<string, string> = {}): any {
        return { headers, socket: { remoteAddress } };
    }

    it('accepts a direct call from a private container address', () => {
        expect(isInternalServiceRequest(request('172.18.0.5'))).toBe(true);
        expect(isInternalServiceRequest(request('::ffff:10.0.0.3'))).toBe(true);
        expect(isInternalServiceRequest(request('127.0.0.1'))).toBe(true);
    });

    it('refuses anything that came through a proxy or from a public address', () => {
        expect(isInternalServiceRequest(request('172.18.0.5', { 'x-forwarded-for': '203.0.113.9' }))).toBe(false);
        expect(isInternalServiceRequest(request('172.18.0.5', { 'cf-connecting-ip': '203.0.113.9' }))).toBe(false);
        expect(isInternalServiceRequest(request('203.0.113.9'))).toBe(false);
        expect(isInternalServiceRequest(request('172.32.0.1'))).toBe(false);
    });
});
