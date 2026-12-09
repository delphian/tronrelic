/**
 * @fileoverview Chooses the language the Content tab filters by after its
 * language list loads.
 *
 * The tab opens on a language visitors can already read, because that is
 * where missing or stale content costs the most. A language the operator
 * already picked is kept as long as it still exists, so reloading the list
 * never moves them off the language they are working through.
 */

import type { IContentLanguageGroups } from './groupContentLanguages';

/**
 * Keep the current language when it is still configured; otherwise pick the
 * first enabled language, then the first one not yet enabled.
 *
 * @param groups - The languages the picker offers, from `groupContentLanguages`.
 * @param current - The language chosen now, or an empty string for none.
 * @returns The language code to filter by, or an empty string when no
 *   language other than English is configured.
 */
export function pickContentLanguage(groups: IContentLanguageGroups, current: string): string {
    const listed = [...groups.enabled, ...groups.disabled];
    const keep = current !== '' && listed.some((language) => language.code === current);

    return keep ? current : (listed[0]?.code ?? '');
}
