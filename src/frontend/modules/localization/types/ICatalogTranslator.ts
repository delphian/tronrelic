/**
 * @fileoverview A translator that can also say whether a key is translated.
 */

import type { ITranslator } from '@/types';

/**
 * The translator core code builds from a localization seed.
 *
 * `t` alone cannot tell a caller whether it returned a translation or the
 * English fallback, and most text does not need to know. A page title written
 * for search engines does: on a translated page an English title is worse
 * than a shorter title that is already translated, so the caller needs to
 * check before choosing. Kept out of the shared `ITranslator` contract
 * because plugins build their own translators and have no catalog to check.
 */
export interface ICatalogTranslator extends ITranslator {
    /**
     * Whether the seed's catalog holds a translation for the key in this
     * translator's namespace. Always false on English pages, which have no
     * catalog.
     *
     * @param key - The same key the caller passes to `t`.
     * @returns True when `t(key, ...)` returns stored translated text.
     */
    has: (key: string) => boolean;
}
