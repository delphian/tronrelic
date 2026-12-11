/**
 * @fileoverview Tests for the usage breakdown `McpUsageService` builds for
 * the `mcp-query-usage-breakdown` AI tool: that a caller's filters travel as
 * bound parameters and never as query text, how rows are shaped, how the row
 * limit is reported, and what is returned when the table cannot be read.
 *
 * ClickHouse is a spy that returns canned rows, so the SQL itself is not
 * executed here.
 */

import { describe, it, expect, vi } from 'vitest';
import type { ISystemLogService } from '@/types';
import { McpUsageService } from '../services/McpUsageService.js';
import { MCP_USAGE_DIMENSIONS, type IMcpUsageBreakdownQuery } from '../services/IMcpUsageBreakdown.js';

/** A logger double whose methods are spies. */
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as ISystemLogService;

/** The aggregate columns of one row, with 64-bit counts as the strings ClickHouse sends. */
const FIGURES = { calls: '12', succeeded: '9', refused: '2', limited: '1', failed: '1', callers: '3', ran: '10', p95: 41.6, cost: '0.25' };

/**
 * Build the service over a ClickHouse double.
 *
 * @param rows - The rows the double answers every query with.
 * @returns The service and the query spy.
 */
function build(rows: unknown[]) {
    const query = vi.fn(async (..._args: unknown[]) => rows);
    const service = new McpUsageService({ query } as any, {} as any, { getAccountsByIds: vi.fn(async () => []) }, logger);
    return { service, query };
}

/**
 * Build a breakdown query with the smallest valid set of fields.
 *
 * @param overrides - Fields to change for one test.
 * @returns The query.
 */
function breakdownQuery(overrides: Partial<IMcpUsageBreakdownQuery> = {}): IMcpUsageBreakdownQuery {
    return { dimension: 'tool', window: '24h', limit: 25, ...overrides };
}

describe('McpUsageService.breakdown', () => {
    it('sends every filter as a bound parameter and asks for one row more than the limit', async () => {
        const { service, query } = build([]);
        await service.breakdown(breakdownQuery({
            dimension: 'clientName', window: '7d', groupId: 'mcp-users', toolName: 'blockchain-get-block', principalKind: 'user', outcome: 'failed', limit: 10
        }));
        const [sql, params] = query.mock.calls[0] as [string, Record<string, unknown>];
        expect(params).toEqual({ hours: 168, group: 'mcp-users', tool: 'blockchain-get-block', kind: 'user', outcome: 'failed', limit: 11 });
        expect(sql).not.toContain('mcp-users');
        expect(sql).not.toContain('blockchain-get-block');
        expect(sql).toContain('client_name AS value');
    });

    it('sends empty filters when none are asked for, so every call in the window is counted', async () => {
        const { service, query } = build([]);
        await service.breakdown(breakdownQuery());
        expect(query.mock.calls[0][1]).toEqual({ hours: 24, group: '', tool: '', kind: '', outcome: '', limit: 26 });
    });

    /**
     * A filter value is text an AI model supplied. Guards against a change
     * that would splice it into the query instead of binding it.
     */
    it('never puts a filter value into the query text', async () => {
        const { service, query } = build([]);
        const hostile = `x' OR 1=1 --`;
        await service.breakdown(breakdownQuery({ groupId: hostile, toolName: hostile }));
        expect(query.mock.calls[0][0]).not.toContain(hostile);
    });

    it('has a query for every dimension, and counts refused calls only for refusalCause', async () => {
        for (const dimension of MCP_USAGE_DIMENSIONS) {
            const { service, query } = build([]);
            await service.breakdown(breakdownQuery({ dimension }));
            const sql = query.mock.calls[0][0] as string;
            expect(sql).toContain('GROUP BY');
            expect(sql.includes(`AND outcome = 'refused'`)).toBe(dimension === 'refusalCause');
        }
    });

    it('shapes a row with numeric figures and an ISO time for the newest call', async () => {
        const { service } = build([{ value: 'blockchain-get-block', ...FIGURES, last_call: '2026-12-09 18:30:15.250' }]);
        const result = await service.breakdown(breakdownQuery());
        expect(result.available).toBe(true);
        expect(result.truncated).toBe(false);
        expect(result.rows).toEqual([{
            value: 'blockchain-get-block',
            lastCallAt: '2026-12-09T18:30:15.250Z',
            calls: 12, succeeded: 9, refused: 2, limited: 1, failed: 1, callers: 3, p95DurationMs: 42, costUsd: 0.25
        }]);
    });

    it('builds a caller row from the kind and id, and drops empty client names', async () => {
        const { service } = build([{
            principal_kind: 'anonymous', principal_id: 'a1b2c3d4e5f60718', client_names: ['claude-code/2.0', ''], ...FIGURES, last_call: '2026-12-09 18:30:15.250'
        }]);
        const result = await service.breakdown(breakdownQuery({ dimension: 'caller' }));
        expect(result.rows[0]).toMatchObject({
            value: 'anonymous:a1b2c3d4e5f60718', principalKind: 'anonymous', principalId: 'a1b2c3d4e5f60718', clientNames: ['claude-code/2.0']
        });
    });

    it('rewrites an hour as ISO 8601 and leaves a day as the ISO date it already is', async () => {
        const hour = build([{ value: '2026-12-09 18:00:00', ...FIGURES, last_call: '2026-12-09 18:30:15.250' }]);
        expect((await hour.service.breakdown(breakdownQuery({ dimension: 'hour' }))).rows[0].value).toBe('2026-12-09T18:00:00.000Z');
        const day = build([{ value: '2026-12-09', ...FIGURES, last_call: '2026-12-09 18:30:15.250' }]);
        expect((await day.service.breakdown(breakdownQuery({ dimension: 'day' }))).rows[0].value).toBe('2026-12-09');
    });

    it('returns only the limit and reports that rows were left out when more matched', async () => {
        const rows = ['a', 'b', 'c'].map(value => ({ value, ...FIGURES, last_call: '2026-12-09 18:30:15.250' }));
        const { service } = build(rows);
        const result = await service.breakdown(breakdownQuery({ limit: 2 }));
        expect(result.rows.map(row => row.value)).toEqual(['a', 'b']);
        expect(result.truncated).toBe(true);
    });

    it('reports the figures as unavailable when ClickHouse is not configured', async () => {
        const service = new McpUsageService(undefined, {} as any, { getAccountsByIds: vi.fn(async () => []) }, logger);
        const result = await service.breakdown(breakdownQuery());
        expect(result).toMatchObject({ available: false, rows: [], truncated: false });
        expect(result.unavailableReason).toContain('ClickHouse is not configured');
    });

    it('reports the figures as unavailable when the table has not been created, and rethrows any other failure', async () => {
        const missing = new McpUsageService(
            { query: vi.fn(async () => { throw new Error('Code: 60. DB::Exception: Table default.mcp_calls does not exist. (UNKNOWN_TABLE)'); }) } as any,
            {} as any, { getAccountsByIds: vi.fn(async () => []) }, logger
        );
        const result = await missing.breakdown(breakdownQuery());
        expect(result.available).toBe(false);
        expect(result.unavailableReason).toContain('mcp_calls table does not exist');

        const broken = new McpUsageService(
            { query: vi.fn(async () => { throw new Error('connection refused'); }) } as any,
            {} as any, { getAccountsByIds: vi.fn(async () => []) }, logger
        );
        await expect(broken.breakdown(breakdownQuery())).rejects.toThrow('connection refused');
    });
});
