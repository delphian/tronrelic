/**
 * @fileoverview Tests for the language choice behind "Translate all".
 *
 * "Translate all" publishes without review, so picking the wrong language
 * overwrites a custom version or brings back a deleted translation. Each rule
 * that keeps a language out of the run is covered directly.
 */

import { describe, it, expect } from 'vitest';
import type { IContentTranslation, ILanguage } from '@/types';
import { selectTranslateAllLanguages } from '../selectTranslateAllLanguages';

/**
 * Build a language with only the fields the selection reads.
 *
 * @param code - The language code.
 * @param enabled - Whether the language is served to visitors.
 * @returns A language record.
 */
function language(code: string, enabled = true): ILanguage {
    return { code, name: code, nativeName: code, direction: 'ltr', enabled } as ILanguage;
}

/**
 * Build a stored translation, up to date and not custom unless overridden.
 *
 * @param code - The translation's language code.
 * @param overrides - The fields a test changes.
 * @returns A translation record.
 */
function translation(code: string, overrides: Partial<IContentTranslation> = {}): IContentTranslation {
    return {
        typeId: 'core:page',
        contentId: 'item-1',
        language: code,
        values: {},
        published: true,
        stale: false,
        custom: false,
        englishChanged: false,
        createdAt: new Date('2026-11-01T00:00:00Z'),
        createdBy: 'user-admin',
        updatedAt: new Date('2026-11-01T00:00:00Z'),
        updatedBy: 'user-admin',
        ...overrides
    };
}

describe('selectTranslateAllLanguages', () => {
    it('picks a language with no translation yet', () => {
        expect(selectTranslateAllLanguages([language('es')], []).map((entry) => entry.code)).toEqual(['es']);
    });

    it('picks a stale translation that is not custom', () => {
        const picked = selectTranslateAllLanguages([language('es')], [translation('es', { stale: true })]);
        expect(picked.map((entry) => entry.code)).toEqual(['es']);
    });

    it('skips an up-to-date translation', () => {
        expect(selectTranslateAllLanguages([language('es')], [translation('es')])).toEqual([]);
    });

    it('skips a custom version even when the English changed', () => {
        const picked = selectTranslateAllLanguages(
            [language('ru')],
            [translation('ru', { custom: true, stale: true, englishChanged: true })]
        );
        expect(picked).toEqual([]);
    });

    it('skips a deleted translation', () => {
        const picked = selectTranslateAllLanguages(
            [language('zh')],
            [translation('zh', { stale: true, deletedAt: new Date('2026-11-02T00:00:00Z') })]
        );
        expect(picked).toEqual([]);
    });

    it('skips a language that is not enabled', () => {
        expect(selectTranslateAllLanguages([language('ja', false)], [])).toEqual([]);
    });

    it('keeps the order of the language list', () => {
        const picked = selectTranslateAllLanguages([language('vi'), language('es'), language('ko')], []);
        expect(picked.map((entry) => entry.code)).toEqual(['vi', 'es', 'ko']);
    });
});
