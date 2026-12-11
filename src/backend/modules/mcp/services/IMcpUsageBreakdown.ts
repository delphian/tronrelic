/**
 * @fileoverview The shapes of an MCP usage breakdown: `mcp_calls` totalled by
 * one chosen column over a window.
 *
 * The usage view on `/system/mcp` totals calls by group, then by tool and
 * caller inside one group. It cannot answer questions such as which client
 * apps call the endpoint, why calls are refused, or how traffic moves from day
 * to day. A breakdown answers those by grouping on one column from a fixed
 * list, which is what the `mcp-query-usage-breakdown` AI tool returns.
 *
 * The list is fixed so that a caller picks a name and never supplies SQL. Each
 * name maps to a query fragment written in `McpUsageService`.
 */

import type { IMcpUsageFigures, McpPrincipalKind, McpUsageWindow } from '@/types';
import type { McpCallOutcome } from './McpCallMeter.js';

/**
 * The columns a breakdown can group by.
 *
 * - `tool`, `group`, `principalKind`, `endpoint`, `outcome` — the stored column
 *   of that name (`group` is `charged_group`, the group whose limits applied).
 * - `caller` — one row per caller: an account, or an anonymous network range.
 * - `clientName` — the caller's self-reported `User-Agent`.
 * - `clientId` — the OAuth client id of a signed-in caller's app.
 * - `refusalCause` — refused calls only, by the limit that refused them, the
 *   reason the tool was not served, or else the governor's status.
 * - `day`, `hour` — the UTC day or hour the call was recorded in.
 */
export const MCP_USAGE_DIMENSIONS = [
    'tool',
    'group',
    'caller',
    'clientName',
    'clientId',
    'principalKind',
    'endpoint',
    'outcome',
    'refusalCause',
    'day',
    'hour'
] as const;

/** One column a breakdown can group by. */
export type McpUsageDimension = typeof MCP_USAGE_DIMENSIONS[number];

/**
 * What to total and which calls to count.
 */
export interface IMcpUsageBreakdownQuery {
    /** The column to group by. */
    dimension: McpUsageDimension;

    /** How far back to look. */
    window: McpUsageWindow;

    /** Count only calls charged to this group. */
    groupId?: string;

    /** Count only calls to this tool. */
    toolName?: string;

    /** Count only calls from this kind of caller. */
    principalKind?: McpPrincipalKind;

    /** Count only calls that ended this way. */
    outcome?: McpCallOutcome;

    /** Most rows to return. */
    limit: number;
}

/**
 * The figures for one value of the grouped column.
 */
export interface IMcpUsageBreakdownRow extends IMcpUsageFigures {
    /**
     * The value the row totals: a tool name, a group id, an ISO 8601 day or
     * hour, and so on. For `caller` it is the kind and id joined by a colon.
     * Empty when the calls carried no value, such as an anonymous call's
     * client id.
     */
    value: string;

    /** ISO 8601 time of the newest call in the row. */
    lastCallAt: string;

    /** The caller's kind, on `caller` rows only. */
    principalKind?: string;

    /** The caller's account id or network hash, on `caller` rows only. */
    principalId?: string;

    /** The caller's three most used client names, on `caller` rows only. */
    clientNames?: string[];
}

/**
 * One breakdown of MCP usage.
 */
export interface IMcpUsageBreakdown {
    /** The column the rows are grouped by. */
    dimension: McpUsageDimension;

    /** The window asked for. */
    window: McpUsageWindow;

    /** ISO 8601 start of the window. */
    windowStart: string;

    /** ISO 8601 end of the window. */
    windowEnd: string;

    /** Whether the accounting table could be read. */
    available: boolean;

    /** A sentence explaining why the figures are unavailable, when they are. */
    unavailableReason?: string;

    /** The rows, busiest first, or newest first for `day` and `hour`. */
    rows: IMcpUsageBreakdownRow[];

    /** Whether more rows matched than `limit` allowed. */
    truncated: boolean;
}
