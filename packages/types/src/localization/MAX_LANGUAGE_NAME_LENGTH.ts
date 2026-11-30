/**
 * @fileoverview Longest language name the backend accepts.
 */

/**
 * Upper bound on `ILanguage.name` and `ILanguage.nativeName`, in characters,
 * after surrounding spaces are trimmed.
 *
 * The native name is shown in the public language switcher, so the limit keeps
 * a pasted paragraph from breaking that widget. It is shared so the Languages
 * tab forms can refuse the same lengths the backend refuses.
 */
export const MAX_LANGUAGE_NAME_LENGTH = 80;
