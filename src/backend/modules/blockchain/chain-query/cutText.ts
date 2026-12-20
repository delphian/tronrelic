/**
 * @fileoverview The one rule for how long a third party's text an AI tool returns may be.
 *
 * Memos, revert messages, contract names, and call parameters are written by
 * whoever sent the transaction, so a single field can be many kilobytes and
 * fill a model's context window. Every blockchain tool cuts such text with
 * this helper, so they all cut at the same length and mark the cut the same way.
 */

/** Longest text field a tool returns as is. */
export const MAX_TOOL_TEXT = 500;

/**
 * Cut a long string so a third party's text cannot fill the response, and
 * say how long it was so the model knows text is missing.
 *
 * @param text - Text from the chain.
 * @returns The text unchanged when short enough, otherwise its first
 *   `MAX_TOOL_TEXT` characters followed by the original length.
 */
export function cutText(text: string): string {
    return text.length > MAX_TOOL_TEXT ? `${text.slice(0, MAX_TOOL_TEXT)}… (${text.length} characters)` : text;
}
