/**
 * @fileoverview The message shown when a language's flag code is not one this
 * site can draw.
 *
 * A deployment's tree-shake list can limit the site to a handful of flags.
 * The backend refuses any other code and the admin form warns about it as it
 * is typed, and both build the message here so they say the same thing.
 */

/**
 * Most codes the message names. A tree-shake list usually holds a handful of
 * flags, and naming them tells the administrator exactly what to type; the
 * full set of more than 250 would bury the message.
 */
const MAX_CODES_LISTED = 30;

/**
 * Explain why a flag code cannot be used and what to use instead.
 *
 * @param code - The code as entered; shown upper-cased, as it would be stored.
 * @param supportedCodes - Every code this build has a flag for.
 * @returns A sentence naming the available codes when there are few, or giving examples when there are many.
 */
export function describeUnsupportedFlag(code: string, supportedCodes: Iterable<string>): string {
    const codes = [...supportedCodes].sort();
    const shown = code.trim().toUpperCase();
    const message = codes.length <= MAX_CODES_LISTED
        ? `This site has no flag for "${shown}". Use one of: ${codes.join(', ')}.`
        : `There is no flag for "${shown}". Use a country code such as ES or BR.`;
    return message;
}
