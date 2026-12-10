/**
 * @fileoverview Tests for the frontend localization helpers whose output
 * search engines and visitors see directly: the translator, the hreflang list,
 * the localized canonical URL, the og:locale value, and the per-language
 * sitemap entries.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ILocalizationPublicConfig } from '@/types';

vi.mock('../observationReporter', () => ({
    reportTranslationObservation: vi.fn()
}));

import { reportTranslationObservation } from '../observationReporter';
import { createTranslator } from '../createTranslator';
import { buildLanguageAlternates } from '../buildLanguageAlternates';
import { absoluteUrl, localizedAbsoluteUrl, toOpenGraphLocale } from '../../../../lib/seo';
import { withLanguageVersions } from '../withLanguageVersions';
import type { ILocalizationSeed } from '../../types';

const SITE = 'https://tronrelic.com';

/** Chinese live on /markets only. */
const CONFIG: ILocalizationPublicConfig = {
    defaultLanguage: 'en',
    languages: [{ code: 'zh', name: 'Chinese', nativeName: '中文', direction: 'ltr', flag: 'CN' }],
    routes: [{ pattern: '/markets', languages: ['zh'] }]
};

/** Build a seed for a page in one language, with translations by namespace and key. */
function seed(language: string, catalog: ILocalizationSeed['catalog']): ILocalizationSeed {
    return { language, direction: 'ltr', path: '/markets', config: CONFIG, siteUrl: SITE, catalog };
}

describe('createTranslator', () => {
    beforeEach(() => {
        vi.mocked(reportTranslationObservation).mockClear();
    });

    it('returns the English text unchanged on an English page', () => {
        const { t } = createTranslator(seed('en', {}), 'core');
        expect(t('title', 'Energy Markets')).toBe('Energy Markets');
        expect(reportTranslationObservation).toHaveBeenCalledWith({
            namespace: 'core', key: 'title', source: 'Energy Markets', path: '/markets'
        }, ['/markets']);
    });

    it('reports no covering route for a page outside every published route', () => {
        createTranslator({ ...seed('en', {}), path: '/about' }, 'core').t('title', 'About');
        expect(reportTranslationObservation).toHaveBeenCalledWith(expect.objectContaining({ path: '/about' }), []);
    });

    it('returns the translation for its own namespace only, with placeholders filled', () => {
        const page = seed('zh', { 'trp-markets': { count: '{count} 个市场' } });
        expect(createTranslator(page, 'trp-markets').t('count', '{count} markets', { count: 4 })).toBe('4 个市场');
        expect(createTranslator(page, 'core').t('count', '{count} markets', { count: 4 })).toBe('4 markets');
    });

    it('reports a translated page that fell back to English as missing', () => {
        createTranslator(seed('zh', {}), 'core').t('title', 'Energy Markets');
        expect(reportTranslationObservation).toHaveBeenCalledWith(
            expect.objectContaining({ key: 'title', missingIn: 'zh' }),
            ['/markets']
        );
    });

    it('says whether its own namespace holds a key, without reporting the check', () => {
        const page = seed('zh', { core: { title: '能源市场' } });
        const translator = createTranslator(page, 'core');
        expect(translator.has('title')).toBe(true);
        expect(translator.has('subtitle')).toBe(false);
        expect(createTranslator(page, 'trp-markets').has('title')).toBe(false);
        expect(reportTranslationObservation).not.toHaveBeenCalled();
    });
});

describe('buildLanguageAlternates', () => {
    it('lists every version plus x-default for a published page', () => {
        expect(buildLanguageAlternates(CONFIG, '/markets', SITE)).toEqual([
            { hrefLang: 'en', href: `${SITE}/markets` },
            { hrefLang: 'zh', href: `${SITE}/zh/markets` },
            { hrefLang: 'x-default', href: `${SITE}/markets` }
        ]);
    });

    it('emits nothing for an English-only page, so its head is unchanged', () => {
        expect(buildLanguageAlternates(CONFIG, '/about', SITE)).toEqual([]);
    });

    /**
     * Next.js writes the home page's canonical link as the bare origin, so an
     * hreflang link with a trailing slash would name a second address for it.
     */
    it('names the home page by the bare origin, matching its canonical link', () => {
        const config = { ...CONFIG, routes: [{ pattern: '/', languages: ['zh'] }] };
        expect(buildLanguageAlternates(config, '/', SITE)).toEqual([
            { hrefLang: 'en', href: SITE },
            { hrefLang: 'zh', href: `${SITE}/zh` },
            { hrefLang: 'x-default', href: SITE }
        ]);
    });
});

describe('absoluteUrl', () => {
    it('writes the home page as the bare origin and appends any other path', () => {
        expect(absoluteUrl(SITE, '/')).toBe(SITE);
        expect(absoluteUrl(SITE)).toBe(SITE);
        expect(absoluteUrl(SITE, '/markets')).toBe(`${SITE}/markets`);
        expect(absoluteUrl(SITE, 'markets')).toBe(`${SITE}/markets`);
        expect(absoluteUrl(SITE, '/?ref=x')).toBe(`${SITE}/?ref=x`);
    });
});

describe('localizedAbsoluteUrl', () => {
    it('leaves English URLs exactly as before', () => {
        expect(localizedAbsoluteUrl(SITE, '/markets')).toBe(`${SITE}/markets`);
        expect(localizedAbsoluteUrl(SITE, '/markets', 'en')).toBe(`${SITE}/markets`);
    });

    it('prefixes same-site paths and URLs for a translated page', () => {
        expect(localizedAbsoluteUrl(SITE, '/markets', 'zh')).toBe(`${SITE}/zh/markets`);
        expect(localizedAbsoluteUrl(SITE, '/', 'zh')).toBe(`${SITE}/zh`);
        expect(localizedAbsoluteUrl(SITE, `${SITE}/blog/post?page=2`, 'zh')).toBe(`${SITE}/zh/blog/post?page=2`);
    });

    it('leaves other hosts alone', () => {
        expect(localizedAbsoluteUrl(SITE, 'https://example.com/x', 'zh')).toBe('https://example.com/x');
        expect(localizedAbsoluteUrl(SITE, 'https://tronrelic.com.evil.test/x', 'zh')).toBe('https://tronrelic.com.evil.test/x');
    });
});

describe('toOpenGraphLocale', () => {
    it('keeps en_US for English and maps bare Chinese to its region', () => {
        expect(toOpenGraphLocale('en')).toBe('en_US');
        expect(toOpenGraphLocale('zh')).toBe('zh_CN');
        expect(toOpenGraphLocale('zh-Hant')).toBe('zh_TW');
    });

    it('maps the bare codes of the other languages the site serves', () => {
        expect(toOpenGraphLocale('es')).toBe('es_ES');
        expect(toOpenGraphLocale('pt')).toBe('pt_BR');
        expect(toOpenGraphLocale('ru')).toBe('ru_RU');
        expect(toOpenGraphLocale('vi')).toBe('vi_VN');
    });

    it('converts a code that names its region', () => {
        expect(toOpenGraphLocale('pt-BR')).toBe('pt_BR');
        expect(toOpenGraphLocale('zh-tw')).toBe('zh_TW');
    });

    it('finds the region in a code that also carries a script or a variant', () => {
        expect(toOpenGraphLocale('zh-Hant-HK')).toBe('zh_HK');
        expect(toOpenGraphLocale('de-DE-1996')).toBe('de_DE');
    });

    it('omits the tag rather than emit a value outside language_TERRITORY', () => {
        expect(toOpenGraphLocale('ja')).toBeUndefined();
    });
});

describe('withLanguageVersions', () => {
    /** The English entry every case starts from. */
    const entry = { url: `${SITE}/markets`, priority: 0.9 };

    it('gives each language version its own entry carrying the full alternate set', () => {
        const entries = withLanguageVersions(CONFIG, SITE, '/markets', entry, new Set(['/markets']));
        const languages = { en: `${SITE}/markets`, zh: `${SITE}/zh/markets`, 'x-default': `${SITE}/markets` };
        expect(entries).toEqual([
            { ...entry, alternates: { languages } },
            { ...entry, url: `${SITE}/zh/markets`, alternates: { languages } }
        ]);
    });

    it('returns an English-only entry unchanged', () => {
        expect(withLanguageVersions(CONFIG, SITE, '/about', entry, new Set())).toEqual([entry]);
    });

    it('skips a translated address another source already listed', () => {
        const seen = new Set(['/markets', '/zh/markets']);
        const entries = withLanguageVersions(CONFIG, SITE, '/markets', entry, seen);
        expect(entries.map(item => item.url)).toEqual([`${SITE}/markets`]);
    });

    it('keeps the English date on the English entry only', () => {
        const dated = { ...entry, lastModified: '2026-01-01T00:00:00.000Z' };
        const entries = withLanguageVersions(CONFIG, SITE, '/markets', dated, new Set(['/markets']));
        expect(entries[0].lastModified).toBe('2026-01-01T00:00:00.000Z');
        expect(entries[1]).not.toHaveProperty('lastModified');
    });

    it('records the translated address so a later source cannot repeat it', () => {
        const seen = new Set(['/markets']);
        withLanguageVersions(CONFIG, SITE, '/markets', entry, seen);
        expect(seen.has('/zh/markets')).toBe(true);
    });
});
