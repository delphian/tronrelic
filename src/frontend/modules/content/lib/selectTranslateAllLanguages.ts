/**
 * @fileoverview Picks the languages the translation editor's "Translate all"
 * button works through for one content item.
 *
 * "Translate all" saves and publishes each translation without review, so it
 * must only touch languages where that cannot throw away someone's work. It
 * covers a language that has no translation yet, and a translation the English
 * has moved on from. It leaves alone an up-to-date translation, a custom
 * version kept deliberately different from the English, a deleted
 * translation, and any language that is not enabled, since visitors are not
 * served that language yet and a paid request for it can wait.
 */

import type { IContentTranslation, ILanguage } from '@/types';

/**
 * Choose the languages "Translate all" should translate and publish, in the
 * order the language list shows them, so the run moves down the list the
 * administrator is looking at.
 *
 * @param languages - Every configured language, as the editor lists them.
 * @param translations - The item's stored translations, deleted ones included.
 * @returns The languages to translate, which may be empty when every enabled
 * language is already up to date.
 */
export function selectTranslateAllLanguages(
    languages: ReadonlyArray<ILanguage>,
    translations: ReadonlyArray<IContentTranslation>
): ILanguage[] {
    const selected = languages.filter((language) => {
        const translation = translations.find((candidate) => candidate.language === language.code);
        const missing = translation === undefined;
        const stale = translation !== undefined && translation.stale && !translation.custom && !translation.deletedAt;

        return language.enabled && (missing || stale);
    });

    return selected;
}
