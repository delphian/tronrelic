/**
 * @fileoverview Stored shape of a configured language.
 */

import type { LanguageDirection } from '@/types';

/**
 * One document in `module_localization_languages`, unique on `code`. The wire
 * form is `ILanguage`, which carries the same fields with ISO date strings.
 */
export interface ILanguageDocument {
    /** BCP 47 code, the URL prefix. */
    code: string;
    /** English name for administrators. */
    name: string;
    /** Name in the language itself, for visitors. */
    nativeName: string;
    /** Script direction. */
    direction: LanguageDirection;
    /**
     * Country code of the switcher flag. Optional because languages stored
     * before the field existed do not carry it; `toLanguage` reads a missing
     * value as no flag.
     */
    flag?: string;
    /**
     * Translation guidance for this language only. Optional because languages
     * stored before the field existed do not carry it; `toLanguage` reads a
     * missing value as no guidance.
     */
    translationPrompt?: string;
    /** Whether visitors can reach the language. */
    enabled: boolean;
    /** When the language was added. */
    createdAt: Date;
    /** When its settings last changed. */
    updatedAt: Date;
}
