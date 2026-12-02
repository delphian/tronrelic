/**
 * @fileoverview Turns the text an admin types into a list of location codes.
 *
 * The country and region lists on `/system/sanctions` are edited as free text,
 * because pasting a list from an OFAC page or a spreadsheet is the common case.
 * This helper reads that text the way the backend will store it, so the form
 * can show which codes it will refuse before the admin presses Save.
 *
 * @module modules/sanctions/lib/parseCodeList
 */

/** The parsed list and the entries that failed the caller's check. */
export interface IParsedCodeList {
    /** Upper-cased, de-duplicated, sorted codes, matching how the backend stores them. */
    codes: string[];
    /** Entries the caller's check refused, in the order they were typed. */
    invalid: string[];
}

/**
 * Split free text into codes and sort out the ones that are malformed.
 *
 * Codes may be separated by commas, spaces, or new lines. Each is trimmed and
 * upper-cased, duplicates are dropped, and the result is sorted, so a list
 * that has not changed compares equal to the saved one.
 *
 * @param text - What the admin typed.
 * @param isValid - The rule a code must pass, such as the region code pattern.
 * @returns The codes that pass and the entries that do not.
 */
export function parseCodeList(text: string, isValid: (code: string) => boolean): IParsedCodeList {
    const entries = text.split(/[\s,]+/).map(entry => entry.trim().toUpperCase()).filter(entry => entry !== '');
    const unique = Array.from(new Set(entries));
    return {
        codes: unique.filter(isValid).sort(),
        invalid: unique.filter(entry => !isValid(entry))
    };
}
