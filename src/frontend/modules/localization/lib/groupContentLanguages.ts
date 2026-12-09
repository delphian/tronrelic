/**
 * @fileoverview Splits the configured languages into the two groups the
 * Content tab's language picker shows.
 *
 * An operator working through content usually wants a language visitors can
 * already read, so the enabled languages come first and the ones still being
 * prepared follow in a group of their own. English is the source every
 * translation is made from, so it is never offered as a target.
 */

import type { ILanguage } from '@/types';
import { DEFAULT_LANGUAGE } from '@/types';

/**
 * The languages a content translation can target, split by whether visitors
 * are served them yet.
 */
export interface IContentLanguageGroups {
    /** Languages visitors can be served, in the order the server listed them. */
    enabled: ILanguage[];

    /** Languages added but not switched on yet, in the order the server listed them. */
    disabled: ILanguage[];
}

/**
 * Split the configured languages into enabled and not yet enabled, leaving
 * English out, so the picker can list enabled languages first.
 *
 * @param languages - Every configured language, as the Languages tab lists them.
 * @returns The two groups, each keeping the server's order.
 */
export function groupContentLanguages(languages: ReadonlyArray<ILanguage>): IContentLanguageGroups {
    const targets = languages.filter((language) => language.code !== DEFAULT_LANGUAGE);
    const groups: IContentLanguageGroups = {
        enabled: targets.filter((language) => language.enabled),
        disabled: targets.filter((language) => !language.enabled)
    };

    return groups;
}
