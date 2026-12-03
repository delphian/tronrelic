/// <reference types="vitest" />

/**
 * Tests for the `<title>` a landing page sends search engines.
 *
 * A translated page must never send the English search title just because
 * nobody has translated it yet, and the search title's key must still be
 * looked up so it shows on `/system/localization` as needing a translation.
 */

import { describe, it, expect, vi } from 'vitest';
import type { ICatalogTranslator } from '../../../localization';
import { resolveLandingSearchTitle } from '../resolveLandingSearchTitle';

const KEY_NODE = { url: '/tools', label: 'Tools' };
const SEO_KEY = 'menu.categories.url::tools.seoTitle';

/**
 * Build a translator over a fixed catalog, with `t` spied on so a test can
 * see which keys were looked up.
 *
 * @param language - The page's language.
 * @param entries - Translations held for the page, by key.
 * @returns The translator.
 */
function translator(language: string, entries: Record<string, string> = {}): ICatalogTranslator {
    return {
        language,
        direction: 'ltr',
        t: vi.fn((key: string, fallback: string) => entries[key] ?? fallback),
        has: (key: string) => entries[key] !== undefined
    };
}

describe('resolveLandingSearchTitle', () => {
    it('adds the site name to the label when no search title is set', () => {
        const title = resolveLandingSearchTitle({
            translator: translator('en'),
            namespace: 'categories',
            keyNode: KEY_NODE,
            translatedLabel: 'Tools',
            seoTitle: '   '
        });
        expect(title).toBe('Tools | TronRelic');
    });

    it('uses the search title as written on an English page', () => {
        const title = resolveLandingSearchTitle({
            translator: translator('en'),
            namespace: 'categories',
            keyNode: KEY_NODE,
            translatedLabel: 'Tools',
            seoTitle: 'Free TRON Tools | TronRelic'
        });
        expect(title).toBe('Free TRON Tools | TronRelic');
    });

    it('uses the translated search title on a translated page', () => {
        const title = resolveLandingSearchTitle({
            translator: translator('zh', { [SEO_KEY]: '免费 TRON 工具 | TronRelic' }),
            namespace: 'categories',
            keyNode: KEY_NODE,
            translatedLabel: '工具',
            seoTitle: 'Free TRON Tools | TronRelic'
        });
        expect(title).toBe('免费 TRON 工具 | TronRelic');
    });

    it('falls back to the translated label when the search title is not translated, and still looks its key up', () => {
        const zh = translator('zh');
        const title = resolveLandingSearchTitle({
            translator: zh,
            namespace: 'categories',
            keyNode: KEY_NODE,
            translatedLabel: '工具',
            seoTitle: 'Free TRON Tools | TronRelic'
        });
        expect(title).toBe('工具 | TronRelic');
        expect(zh.t).toHaveBeenCalledWith(SEO_KEY, 'Free TRON Tools | TronRelic');
    });
});
