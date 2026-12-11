/**
 * @file McpPrincipalKind.ts
 *
 * The kinds of caller the MCP endpoint can identify.
 */

/**
 * What kind of caller made an MCP request.
 *
 * - `user` — a signed-in account, identified by an OAuth access token.
 * - `anonymous` — a caller who sent no credentials, identified only by a
 *   salted hash of its network address.
 *
 * Both kinds call the same URL, `/mcp`.
 *
 * API keys are the planned third kind (`api-key`): a key issued to an
 * account, sent to `/mcp`, and charged to the account's groups. It is
 * not part of this union yet, because nothing issues keys. Adding it means
 * adding the member here, an authenticator in the MCP module, and nothing in
 * the accounting table, which already records the kind as a string.
 */
export type McpPrincipalKind = 'user' | 'anonymous';
