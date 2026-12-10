/**
 * @fileoverview Keep the links inside a rendered page or post body in the page's language.
 *
 * Menus and buttons localize their links one at a time through `localizeHref`,
 * but a body arrives as one block of HTML from the shared markdown renderer.
 * Without this step, a reader of a translated post who follows a link in its
 * text lands on the English page, even when that page is published in their
 * language. Both body renderers, the server one for CMS pages and the one
 * plugins receive as `context.ui.EmbeddedContent`, call this before injecting
 * the HTML, so every stored body is covered without editing it.
 */

import type { ILocalizationPublicConfig } from './ILocalizationPublicConfig.js';
import { DEFAULT_LANGUAGE } from './DEFAULT_LANGUAGE.js';
import { localizeSiteHref } from './localizeSiteHref.js';
import { rewriteAnchorHrefs } from '../markdown/rewriteAnchorHrefs.js';

/**
 * Point every on-site link in body HTML at its version in the page's
 * language, where that version is published.
 *
 * Root-relative links and absolute links on this site's origin both change;
 * links to other sites, fragments, and links whose target is not published in
 * the language are left as written. English pages return the HTML untouched.
 *
 * @param html - Sanitized body HTML from the shared markdown renderer.
 * @param language - The language of the page the body appears on.
 * @param config - The public localization snapshot, which says where each language is live.
 * @param siteUrl - This site's public origin, used to recognize absolute links to it.
 * @returns The HTML to inject.
 */
export function localizeHtmlLinks(html: string, language: string, config: ILocalizationPublicConfig, siteUrl: string): string {
    const localized = language === DEFAULT_LANGUAGE
        ? html
        : rewriteAnchorHrefs(html, href => localizeSiteHref(href, language, config, siteUrl));
    return localized;
}
