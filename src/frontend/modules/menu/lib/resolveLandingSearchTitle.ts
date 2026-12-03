/**
 * @fileoverview Chooses the `<title>` a landing page sends search engines.
 *
 * A menu category page such as `/tools` and a page structure landing page
 * such as `/articles` take their heading from a short label, often one word.
 * Used as the title, that word tells a searcher nothing and carries no brand.
 * Both kinds of landing page can therefore store a title written for search
 * engines, `seoTitle`, and this helper decides what goes out.
 *
 * Rules:
 * - With no `seoTitle`, the title is the translated label followed by the site name.
 * - With a `seoTitle`, an English page uses it, and a translated page uses its
 *   translation. A translated page whose `seoTitle` has no translation yet
 *   falls back to the translated label and site name, because an English
 *   title on a translated page does not match the page's language.
 *
 * @module modules/menu/lib/resolveLandingSearchTitle
 */

import type { MenuNodeSerialized } from '@/shared';
import { DEFAULT_LANGUAGE } from '@/types';
import type { ICatalogTranslator } from '../../localization';
import { SITE_NAME } from '../../../lib/seo';
import { menuTranslationKey } from './menuTranslationKey';

/**
 * Inputs describing the landing page whose title is being chosen.
 */
export interface ILandingSearchTitleInput {
    /** The translator for the request's language, built from the localization seed. */
    translator: ICatalogTranslator;
    /** The menu namespace the landing page's translation keys belong to. */
    namespace: string;
    /** The node or root the keys are built from; only `url` and `label` are read. */
    keyNode: Pick<MenuNodeSerialized, 'url' | 'label'>;
    /** The label already translated for this page, used for the fallback title. */
    translatedLabel: string;
    /** The stored English search title; empty or absent when none is set. */
    seoTitle?: string;
}

/**
 * Pick the landing page's `<title>`.
 *
 * The search title's key is always looked up through `t`, even when the
 * fallback wins, so the key is reported to `/system/localization` and shows
 * there as missing until someone translates it.
 *
 * @param input - The translator, keys, translated label, and stored search title.
 * @returns The title to pass to `buildMetadata`.
 */
export function resolveLandingSearchTitle(input: ILandingSearchTitleInput): string {
    const { translator, namespace, keyNode, translatedLabel } = input;
    const seoTitle = input.seoTitle?.trim() ?? '';
    let title = `${translatedLabel} | ${SITE_NAME}`;

    if (seoTitle) {
        const key = menuTranslationKey(namespace, keyNode, 'seoTitle');
        const translated = translator.t(key, seoTitle);
        if (translator.language === DEFAULT_LANGUAGE || translator.has(key)) {
            title = translated;
        }
    }

    return title;
}
