/**
 * @fileoverview Point a link at the page's language, whether it is written as a
 * root-relative path or as an absolute URL on this site.
 *
 * `localizeHref` changes only root-relative paths. Stored body text often
 * links to this site with absolute URLs instead: blog posts are written that
 * way so their links survive syndication, and a machine translation keeps
 * them. On a translated page those links would send the reader back to the
 * English page, so this helper treats an absolute URL on the site's own
 * origin the same way as the path it names.
 */

import type { ILocalizationPublicConfig } from './ILocalizationPublicConfig.js';
import { DEFAULT_LANGUAGE } from './DEFAULT_LANGUAGE.js';
import { isOnSitePath } from './isOnSitePath.js';
import { localizeHref } from './localizeHref.js';
import { resolveLocalizedPath } from './resolveLocalizedPath.js';

/** An absolute URL on this site, split into its origin and the path after it. */
interface ISiteUrlParts {
    /** The origin exactly as the link wrote it, such as `https://tronrelic.com`. */
    origin: string;
    /** The root-relative remainder, with any query string or fragment. */
    rest: string;
}

/**
 * Split a link into the site origin it starts with and the root-relative
 * remainder.
 *
 * The two origins are compared after parsing, so a spelling a browser treats
 * as this site counts: `https://tronrelic.com:443` is the same origin as
 * `https://tronrelic.com`. A non-default port, a longer host such as
 * `https://tronrelic.com.example`, another scheme, and a host behind userinfo
 * such as `https://tronrelic.com@example.org` parse to a different origin.
 * Only the origin is parsed; both parts are sliced from the link as written,
 * so a link this helper does not localize keeps its exact spelling.
 *
 * @param href - The link as written.
 * @param siteUrl - This site's public origin, with or without a trailing slash.
 * @returns The two parts, or null when the link is not an absolute URL on this site.
 */
function splitSiteUrl(href: string, siteUrl: string): ISiteUrlParts | null {
    let parts: ISiteUrlParts | null = null;
    // Everything from the scheme up to the first `/`, `?`, `#`, or backslash is
    // the origin as written. Browsers read a backslash in an http(s) URL as a
    // path separator, so it must end the origin rather than be swallowed by it.
    const written = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/?#\\]*/.exec(href);
    const tail = written === null ? '' : href.slice(written[0].length);

    if (written !== null && (tail === '' || /^[/?#]/.test(tail))) {
        // `new URL` throws on a link or site URL it cannot parse, including an
        // empty site URL; this also runs in visitors' browsers.
        try {
            if (new URL(href).origin === new URL(siteUrl).origin) {
                parts = { origin: written[0], rest: tail.startsWith('/') ? tail : `/${tail}` };
            }
        } catch {
            parts = null;
        }
    }

    return parts;
}

/**
 * Resolve the `.` and `..` segments of a root-relative pathname, the way a
 * browser does before it sends the request.
 *
 * The publication check has to run against the path the browser will ask
 * for. `/blog/../markets` is sent as `/markets`, so checking `/blog/*` and
 * prefixing the path as written would give `/zh/blog/../markets`, which
 * arrives as `/zh/markets` and returns 404 where the plain link worked.
 * Anything that is not a root-relative path, such as `mailto:`, a fragment,
 * or `//host`, is returned untouched. Empty segments are kept, because
 * browsers do not collapse them.
 *
 * @param pathname - The path part of the link, with no query string or fragment.
 * @returns The pathname a browser would request.
 */
function normalizeSitePathname(pathname: string): string {
    let normalized = pathname;

    if (isOnSitePath(pathname)) {
        const segments = pathname.split('/').slice(1);
        const resolved: string[] = [];
        for (let index = 0; index < segments.length; index++) {
            const segment = segments[index];
            if (segment === '.' || segment === '..') {
                if (segment === '..') {
                    resolved.pop();
                }
                // A dot segment in the last position leaves a trailing slash.
                if (index === segments.length - 1) {
                    resolved.push('');
                }
            } else {
                resolved.push(segment);
            }
        }
        normalized = `/${resolved.join('/')}`;
    }

    return normalized;
}

/**
 * Test whether a pathname is written in a form the browser rewrites before it
 * sends the request, in a way `normalizeSitePathname` cannot see.
 *
 * The URL parser reads `%2e` as a dot, reads a backslash as a path separator,
 * and drops tabs and newlines, so `/blog/%2e%2e/about` and `/blog/..\about`
 * are both requested as `/about`. Resolving those spellings here would mean
 * reimplementing part of that parser, and they are rare in authored bodies,
 * so a link containing one is left in English instead: the English page
 * always exists, while a prefix read off the wrong route would 404.
 *
 * @param pathname - The path part of the link, with no query string or fragment.
 * @returns True when the link has to be left exactly as it was written.
 */
function hidesBrowserNormalization(pathname: string): boolean {
    const encodedDotSegment = /^(?:\.|%2e){1,2}$/i;
    const hidden = pathname.includes('\\')
        || /[\t\n\r]/.test(pathname)
        || pathname.split('/').some(segment => segment.includes('%') && encodedDotSegment.test(segment));

    return hidden;
}

/**
 * Add the current language's prefix to an on-site link when its target is
 * live in that language, keeping an absolute link absolute.
 *
 * Both the publication check and the prefixed link use the pathname a
 * browser would request, so a link written with `.` or `..` segments is
 * judged by where it actually lands. A path that hides a dot segment behind
 * `%2e`, a backslash, or a stripped tab or newline is left exactly as
 * written, because the browser resolves it somewhere this check cannot see.
 *
 * A link that already names a live language version, such as `/ru/markets`
 * when Russian is published there, is left as written, so a translation
 * that already links to its own language is never prefixed twice.
 *
 * @param href - The link as written, such as `/markets` or `https://tronrelic.com/markets?x=1`.
 * @param language - The language of the page the link appears on.
 * @param config - The public localization snapshot, which says where each language is live.
 * @param siteUrl - This site's public origin, used to recognize absolute links
 *   to it; an empty string localizes root-relative links only.
 * @returns The link to render.
 */
export function localizeSiteHref(href: string, language: string, config: ILocalizationPublicConfig, siteUrl: string): string {
    let localized = href;
    const site = splitSiteUrl(href, siteUrl);
    const written = site ? site.rest : href;
    const suffixStart = written.search(/[?#]/);
    const pathname = normalizeSitePathname(suffixStart === -1 ? written : written.slice(0, suffixStart));
    const path = suffixStart === -1 ? pathname : `${pathname}${written.slice(suffixStart)}`;

    if (language !== DEFAULT_LANGUAGE && !hidesBrowserNormalization(pathname)
        && resolveLocalizedPath(pathname, config).language === DEFAULT_LANGUAGE) {
        const localizedPath = localizeHref(path, language, config);
        if (localizedPath !== path) {
            localized = site ? `${site.origin}${localizedPath}` : localizedPath;
        }
    }

    return localized;
}
