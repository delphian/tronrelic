/**
 * @fileoverview Tests for the helpers behind the Content tab of
 * `/system/localization`: grouping the language picker, choosing its default,
 * and building the item query.
 *
 * The query rules matter most. The backend refuses a status filter with no
 * language, so a query built wrongly would leave the tab showing an error
 * instead of a list whenever no language is configured.
 */

import { describe, it, expect } from 'vitest';
import type { ILanguage } from '@/types';
import { MAX_CONTENT_TRANSLATION_PAGE_SIZE } from '@/types';
import { groupContentLanguages } from '../groupContentLanguages';
import { pickContentLanguage } from '../pickContentLanguage';
import { buildContentItemQuery } from '../buildContentItemQuery';

/**
 * Build a language with only the fields the helpers read.
 *
 * @param code - The language code.
 * @param enabled - Whether the language is served to visitors.
 * @returns A language record.
 */
function language(code: string, enabled = true): ILanguage {
    return { code, name: code, nativeName: code, direction: 'ltr', enabled } as ILanguage;
}

describe('groupContentLanguages', () => {
    it('puts enabled languages in one group and the rest in the other, keeping the server order', () => {
        const groups = groupContentLanguages([language('zh', false), language('es'), language('ja', false), language('ru')]);
        expect(groups.enabled.map((entry) => entry.code)).toEqual(['es', 'ru']);
        expect(groups.disabled.map((entry) => entry.code)).toEqual(['zh', 'ja']);
    });

    it('never offers English as a target', () => {
        const groups = groupContentLanguages([language('en'), language('es')]);
        expect(groups.enabled.map((entry) => entry.code)).toEqual(['es']);
    });
});

describe('pickContentLanguage', () => {
    it('picks the first enabled language when none is chosen', () => {
        const groups = groupContentLanguages([language('zh', false), language('es'), language('ru')]);
        expect(pickContentLanguage(groups, '')).toBe('es');
    });

    it('falls back to the first language not yet enabled when none is enabled', () => {
        const groups = groupContentLanguages([language('zh', false), language('ja', false)]);
        expect(pickContentLanguage(groups, '')).toBe('zh');
    });

    it('keeps the chosen language while it is still configured', () => {
        const groups = groupContentLanguages([language('es'), language('zh', false)]);
        expect(pickContentLanguage(groups, 'zh')).toBe('zh');
    });

    it('moves off a language that was removed', () => {
        const groups = groupContentLanguages([language('es')]);
        expect(pickContentLanguage(groups, 'zh')).toBe('es');
    });

    it('returns no language when only English is configured', () => {
        expect(pickContentLanguage(groupContentLanguages([]), '')).toBe('');
    });
});

describe('buildContentItemQuery', () => {
    it('sends the language with a status filter and works out the offset from the page', () => {
        expect(buildContentItemQuery('core:page', 'zh', 'missing', 3, 25)).toEqual({
            typeId: 'core:page',
            language: 'zh',
            status: 'missing',
            limit: 25,
            offset: 50
        });
    });

    it('leaves the language out when every item is listed, since the backend ignores it', () => {
        const query = buildContentItemQuery('blog:post', 'zh', 'all', 1, 25);
        expect(query.status).toBe('all');
        expect(query.language).toBeUndefined();
    });

    it('lists every item when no language is chosen, whatever the status picker holds', () => {
        const query = buildContentItemQuery('blog:post', '', 'stale', 1, 25);
        expect(query.status).toBe('all');
        expect(query.language).toBeUndefined();
    });

    it('caps the page size at the backend limit', () => {
        const query = buildContentItemQuery('core:page', 'zh', 'all', 2, 500);
        expect(query.limit).toBe(MAX_CONTENT_TRANSLATION_PAGE_SIZE);
        expect(query.offset).toBe(MAX_CONTENT_TRANSLATION_PAGE_SIZE);
    });
});
