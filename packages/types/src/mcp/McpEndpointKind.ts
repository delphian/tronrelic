/**
 * @file McpEndpointKind.ts
 *
 * The values recorded for the MCP address a call arrived through.
 */

/**
 * Which MCP address a call arrived through, as stored in the `mcp_calls`
 * accounting table and on each audit record.
 *
 * - `oauth` — `/mcp`, the only MCP endpoint. It serves signed-in members, who
 *   authenticate with OAuth, and anonymous callers, who send no credentials.
 *   Every call recorded today carries this value.
 * - `public` — `/mcp/public`, an anonymous-only address that has been removed.
 *   Nothing produces this value any more. It stays in the union because rows
 *   and audit records written while that address existed still carry it until
 *   they expire: 13 months for `mcp_calls`, 90 days for the audit trail.
 */
export type McpEndpointKind = 'oauth' | 'public';
