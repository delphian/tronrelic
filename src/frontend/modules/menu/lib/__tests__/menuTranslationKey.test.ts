/// <reference types="vitest" />

/**
 * Translation key tests for menu item labels, descriptions, and search titles.
 *
 * The key must stay the same across backend restarts, so it comes from the
 * item's URL rather than its id, and it must match the format the backend's
 * observation intake accepts, or every menu key would be refused.
 */

import { describe, it, expect } from 'vitest';
import { menuTranslationKey, menuSectionTranslationKey } from '../menuTranslationKey';

/** The key format `POST /api/localization/observations` accepts. */
const BACKEND_KEY_PATTERN = /^[A-Za-z0-9_.:-]{1,200}$/;

describe('menuTranslationKey', () => {
    it('keys an item with a URL by namespace and URL, never by label', () => {
        const key = menuTranslationKey('main', { url: '/resource-markets', label: 'Markets' });
        expect(key).toBe('menu.main.url::resource-markets');
        expect(menuTranslationKey('main', { url: '/resource-markets', label: 'Energy Markets' })).toBe(key);
    });

    it('keeps the namespace in the key so two menus can label one URL differently', () => {
        expect(menuTranslationKey('footer', { url: '/about', label: 'About' }))
            .not.toBe(menuTranslationKey('main', { url: '/about', label: 'About' }));
    });

    it('keeps URLs that differ only by slash and underscore apart', () => {
        expect(menuTranslationKey('main', { url: '/a/b', label: 'X' }))
            .not.toBe(menuTranslationKey('main', { url: '/a_b', label: 'X' }));
    });

    it('falls back to the label for an item with no URL', () => {
        expect(menuTranslationKey('main', { label: ' Tools ' })).toBe('menu.main.label:tools');
    });

    it('gives the description its own key beside the label key', () => {
        const node = { url: '/tools', label: 'Tools' };
        expect(menuTranslationKey('main', node, 'description')).toBe('menu.main.url::tools.description');
    });

    it('keeps the description suffix when a long URL hits the length cap', () => {
        const node = { url: `/${'x'.repeat(400)}`, label: 'Long' };
        const labelKey = menuTranslationKey('main', node);
        const descriptionKey = menuTranslationKey('main', node, 'description');
        expect(descriptionKey.endsWith('.description')).toBe(true);
        expect(descriptionKey).not.toBe(labelKey);
    });

    it('gives the search title its own key, apart from the label and description keys', () => {
        const node = { url: '/tools', label: 'Tools' };
        expect(menuTranslationKey('main', node, 'seoTitle')).toBe('menu.main.url::tools.seoTitle');

        const long = { url: `/${'x'.repeat(400)}`, label: 'Long' };
        const seoKey = menuTranslationKey('main', long, 'seoTitle');
        expect(seoKey.endsWith('.seoTitle')).toBe(true);
        expect(seoKey).toMatch(BACKEND_KEY_PATTERN);
        expect(seoKey).not.toBe(menuTranslationKey('main', long, 'description'));
    });

    it('produces keys the backend accepts for query strings, spaces, non-Latin text, and long URLs', () => {
        const nodes = [
            { url: '/system/widgets?tab=placements', label: 'Placements' },
            { url: 'https://example.com/a b', label: 'External' },
            { label: '工具' },
            { url: `/${'x'.repeat(400)}`, label: 'Long' }
        ];
        for (const node of nodes) {
            expect(menuTranslationKey('main', node)).toMatch(BACKEND_KEY_PATTERN);
            expect(menuTranslationKey('main', node, 'description')).toMatch(BACKEND_KEY_PATTERN);
        }
    });

    it('leaves a key readable when nothing had to be replaced or shortened', () => {
        expect(menuTranslationKey('main', { url: '/tools/address-converter', label: 'Converter' }))
            .toBe('menu.main.url::tools:address-converter');
    });

    it('keeps URLs apart when different unaccepted characters would flatten alike', () => {
        expect(menuTranslationKey('main', { url: '/foo bar', label: 'A' }))
            .not.toBe(menuTranslationKey('main', { url: '/foo+bar', label: 'A' }));
        expect(menuTranslationKey('main', { url: '/工具', label: 'A' }))
            .not.toBe(menuTranslationKey('main', { url: '/测试', label: 'A' }));
    });

    it('keeps URLs apart when they share their first 200 characters', () => {
        const shared = 'y'.repeat(250);
        expect(menuTranslationKey('main', { url: `/${shared}/one`, label: 'A' }))
            .not.toBe(menuTranslationKey('main', { url: `/${shared}/two`, label: 'A' }));
    });

    it('keeps labels apart when different unaccepted characters would flatten alike', () => {
        expect(menuTranslationKey('main', { label: '工具' }))
            .not.toBe(menuTranslationKey('main', { label: '表格' }));
    });
});

describe('menuSectionTranslationKey', () => {
    const tools = { url: '/tools', label: 'Tools' };

    it('starts from the container label key and names the heading readably', () => {
        const key = menuSectionTranslationKey('main', tools, 'Safety checks');
        expect(key.startsWith('menu.main.url::tools.section.safety-checks.')).toBe(true);
        expect(key).toMatch(BACKEND_KEY_PATTERN);
    });

    it('gives the same heading the same key once trimmed', () => {
        expect(menuSectionTranslationKey('main', tools, '  Safety checks '))
            .toBe(menuSectionTranslationKey('main', tools, 'Safety checks'));
    });

    it('keeps headings apart when they differ only in case or punctuation', () => {
        expect(menuSectionTranslationKey('main', tools, 'Safety checks'))
            .not.toBe(menuSectionTranslationKey('main', tools, 'Safety Checks'));
        expect(menuSectionTranslationKey('main', tools, 'Wallet utilities'))
            .not.toBe(menuSectionTranslationKey('main', tools, 'Wallet-utilities'));
    });

    it('keeps one heading apart on two landing pages', () => {
        expect(menuSectionTranslationKey('main', tools, 'Safety checks'))
            .not.toBe(menuSectionTranslationKey('main', { url: '/articles', label: 'Articles' }, 'Safety checks'));
    });

    it('produces accepted keys for non-Latin headings, long headings, and long container URLs', () => {
        const keys = [
            menuSectionTranslationKey('main', tools, '趣味'),
            menuSectionTranslationKey('main', tools, 'x'.repeat(60)),
            menuSectionTranslationKey('main', { url: `/${'y'.repeat(400)}`, label: 'Long' }, 'Safety checks')
        ];
        for (const key of keys) {
            expect(key).toMatch(BACKEND_KEY_PATTERN);
        }
        expect(keys[0]).toMatch(/^menu\.main\.url::tools\.section\.[0-9a-f]{8}$/);
        expect(keys[2]).toContain('.section.safety-checks.');
    });

    it('never collides with the label, description, or search title keys of the container', () => {
        const sectionKey = menuSectionTranslationKey('main', tools, 'description');
        expect(sectionKey).not.toBe(menuTranslationKey('main', tools, 'description'));
        expect(sectionKey).not.toBe(menuTranslationKey('main', tools, 'seoTitle'));
        expect(sectionKey).not.toBe(menuTranslationKey('main', tools));
    });
});
