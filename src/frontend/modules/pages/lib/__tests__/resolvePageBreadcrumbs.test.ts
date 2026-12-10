/// <reference types="vitest" />

/**
 * Breadcrumb trail tests for CMS pages.
 *
 * The trail comes from the page structure, not the page's address, so these
 * pin that a page gets exactly the steps the backend sent whatever its slug
 * is. They also guard the failure search engines punish on a translated page:
 * a crumb that links a translated address nobody published.
 */

import { describe, it, expect, vi } from 'vitest';
import type { ILocalizationPublicConfig } from '@/types';
import type { ILocalizationSeed } from '../../../localization/types';

vi.mock('../../../localization/server', () => ({
    fetchLocalizationSeed: vi.fn()
}));

vi.mock('../../../localization/lib/observationReporter', () => ({
    reportTranslationObservation: vi.fn()
}));

import { resolvePageBreadcrumbs } from '../resolvePageBreadcrumbs';
import type { IPageBreadcrumbDependencies } from '../resolvePageBreadcrumbs';

const SITE_URL = 'https://tronrelic.com';

/** Chinese is live, with the home page and `/tools` published in it but not `/articles`. */
const CONFIG: ILocalizationPublicConfig = {
    defaultLanguage: 'en',
    languages: [{ code: 'zh', name: 'Chinese', nativeName: '中文', direction: 'ltr', flag: 'CN' }],
    routes: [
        { pattern: '/', languages: ['zh'] },
        { pattern: '/tools', languages: ['zh'] },
        { pattern: '/tools/*', languages: ['zh'] }
    ]
};

/**
 * Build the seed a language renders with, holding the translations the tests rely on.
 *
 * @param language - The language being rendered.
 */
function seedFor(language: string): ILocalizationSeed {
    const catalog: ILocalizationSeed['catalog'] = language === 'zh'
        ? { core: { 'breadcrumbs.home': '首页', 'menu.main.url::tools': '工具' } }
        : {};
    return { language, direction: 'ltr', path: '/', config: CONFIG, siteUrl: SITE_URL, catalog };
}

/** The lookups every test uses: a seed per language and no backend. */
const DEPENDENCIES: IPageBreadcrumbDependencies = {
    fetchSeed: async (language) => seedFor(language)
};

describe('resolvePageBreadcrumbs', () => {
    it('runs from home through the steps the page structure gives to the page', async () => {
        const trail = await resolvePageBreadcrumbs(
            { slug: '/tools/whales', title: 'TRX Whale Tracker' },
            [{ label: 'Tools', url: '/tools' }],
            'en',
            SITE_URL,
            DEPENDENCIES
        );

        expect(trail).toEqual([
            { name: 'Home', href: '/', url: 'https://tronrelic.com' },
            { name: 'Tools', href: '/tools', url: 'https://tronrelic.com/tools' },
            { name: 'TRX Whale Tracker', href: '/tools/whales', url: 'https://tronrelic.com/tools/whales' }
        ]);
    });

    /**
     * The page's address says `/p`, which is not a page at all. Its place
     * comes only from the structure, which is the point of the change.
     */
    it('takes the section from the structure, not from the page address', async () => {
        const trail = await resolvePageBreadcrumbs(
            { slug: '/p/tronlink-energy', title: 'How to Get Energy in TronLink' },
            [{ label: 'Articles', url: '/articles' }],
            'en',
            SITE_URL,
            DEPENDENCIES
        );

        expect(trail.map(item => item.href)).toEqual(['/', '/articles', '/p/tronlink-energy']);
    });

    it('gives a page placed under no root only the home step and itself, whatever its address', async () => {
        const trail = await resolvePageBreadcrumbs(
            { slug: '/tools/unplaced', title: 'Unplaced' },
            [],
            'en',
            SITE_URL,
            DEPENDENCIES
        );

        expect(trail.map(item => item.url)).toEqual([
            'https://tronrelic.com',
            'https://tronrelic.com/tools/unplaced'
        ]);
    });

    it('translates names and links translated addresses only where they are published', async () => {
        const trail = await resolvePageBreadcrumbs(
            { slug: '/tools/whales', title: 'TRX 巨鲸追踪器' },
            [{ label: 'Tools', url: '/tools' }],
            'zh',
            SITE_URL,
            DEPENDENCIES
        );

        expect(trail).toEqual([
            { name: '首页', href: '/zh', url: 'https://tronrelic.com/zh' },
            { name: '工具', href: '/zh/tools', url: 'https://tronrelic.com/zh/tools' },
            { name: 'TRX 巨鲸追踪器', href: '/zh/tools/whales', url: 'https://tronrelic.com/zh/tools/whales' }
        ]);
    });

    it('falls back to the English address for a step not published in the language', async () => {
        const trail = await resolvePageBreadcrumbs(
            { slug: '/articles/tron-trc10-token', title: 'TRC10' },
            [{ label: 'Articles', url: '/articles' }],
            'zh',
            SITE_URL,
            DEPENDENCIES
        );

        expect(trail[1]).toEqual({ name: 'Articles', href: '/articles', url: 'https://tronrelic.com/articles' });
    });

    it('returns an empty trail when the page metadata could not be read', async () => {
        const trail = await resolvePageBreadcrumbs(null, [{ label: 'Tools', url: '/tools' }], 'en', SITE_URL, DEPENDENCIES);

        expect(trail).toEqual([]);
    });
});
