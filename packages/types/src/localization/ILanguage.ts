/**
 * @fileoverview A language the site can be translated into.
 */

import type { LanguageDirection } from './LanguageDirection.js';

/**
 * One configured language other than the default.
 *
 * An administrator adds a language before translating anything into it, and
 * the language stays invisible to visitors until `enabled` is true. Enabling a
 * language does not publish any page in it: each route still has to list the
 * language before its `/<code>/...` URL answers. That split is what lets a
 * language be switched on and rolled out one route at a time.
 */
export interface ILanguage {
    /** BCP 47 code used as the URL prefix and `hreflang` value, e.g. `zh` or `pt-BR`. */
    code: string;

    /** English name shown to administrators, e.g. `Chinese (Simplified)`. */
    name: string;

    /** Name in the language itself, shown to visitors in the language switcher, e.g. `简体中文`. */
    nativeName: string;

    /** Script direction, written to the `dir` attribute of `<html>`. */
    direction: LanguageDirection;

    /**
     * Country code of the flag shown beside the language in the switcher, such
     * as `ES` or `BR`, or a subdivision code the flag set carries, such as
     * `GB-WLS`. A language code does not name one country (`es` is spoken in
     * Spain and Mexico), so an administrator chooses it. Empty when no flag is
     * set; the switcher then shows the short code where it would show a flag.
     */
    flag: string;

    /**
     * Translation guidance for this language only, such as its glossary,
     * register, and how to address the reader. Both AI Suggest features add
     * it to their shared system prompt when they translate into this
     * language, so rules for one language are never sent with another's
     * requests. Empty when the language has no guidance of its own.
     */
    translationPrompt: string;

    /**
     * Whether visitors can reach this language at all. While false, a
     * `/<code>/...` URL is treated as an ordinary English path, so it never
     * takes over a page that already lives at that address.
     */
    enabled: boolean;

    /** ISO timestamp of when the language was added. */
    createdAt: string;

    /** ISO timestamp of the last change to the language's settings. */
    updatedAt: string;
}
