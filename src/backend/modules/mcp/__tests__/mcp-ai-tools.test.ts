/**
 * @fileoverview Tests for the MCP usage AI tools: how each is classified, the
 * admin check, input validation, the result shape, and registration on the AI
 * tool registry.
 *
 * The tools are built against plain doubles, so no ClickHouse connection or
 * identity service is needed.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { IAiTool, IMcpUsageFigures, IMcpUsageReport, ISystemLogService, IToolEndUserPrincipal, McpUsageWindow } from '@/types';
import { AI_TOOL_NAME_PATTERN } from '@/types';
import { createMockServiceRegistry } from '../../../tests/vitest/mocks/service-registry.js';
import { AI_TOOL_NAMES, buildMcpAiTools, registerMcpAiTools, type IMcpAiToolDependencies } from '../ai-tools.js';
import type { IMcpUsageBreakdown, IMcpUsageBreakdownQuery } from '../services/IMcpUsageBreakdown.js';

/**
 * Build a logger double whose methods are spies.
 *
 * @returns A logger the code under test can call freely.
 */
function buildLogger(): ISystemLogService {
    const logger = {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
        child: () => logger
    } as unknown as ISystemLogService;
    return logger;
}

/** One set of figures the doubles return. */
const FIGURES: IMcpUsageFigures = { calls: 12, succeeded: 9, refused: 2, limited: 1, failed: 1, callers: 3, p95DurationMs: 42, costUsd: 0.25 };

/** The report the usage double returns. */
const REPORT: IMcpUsageReport = {
    window: '24h',
    windowStart: '2026-12-08T18:00:00.000Z',
    windowEnd: '2026-12-09T18:00:00.000Z',
    available: true,
    totals: FIGURES,
    groups: [{ groupId: 'anonymous', callsLast24h: 12, poolCallsPerDay: 5000, enabled: true, ...FIGURES }]
};

/** The signed-in admin and non-admin callers. */
const adminCaller: IToolEndUserPrincipal = { userId: 'admin-user' };
const memberCaller: IToolEndUserPrincipal = { userId: 'member-user' };

describe('MCP usage AI tools', () => {
    let deps: IMcpAiToolDependencies;
    let logger: ISystemLogService;
    let tools: Record<string, IAiTool>;

    /**
     * Call one tool the way the governor does.
     *
     * @param name - The tool's name.
     * @param input - The arguments the model supplied.
     * @param principal - The signed-in caller, when there is one.
     * @returns The tool's answer.
     */
    const call = (name: string, input: Record<string, unknown>, principal?: IToolEndUserPrincipal) =>
        tools[name].handler(input, principal) as Promise<Record<string, unknown>>;

    beforeEach(() => {
        logger = buildLogger();
        deps = {
            report: vi.fn(async (window: McpUsageWindow) => ({ ...REPORT, window })),
            breakdown: vi.fn(async (query: IMcpUsageBreakdownQuery): Promise<IMcpUsageBreakdown> => ({
                dimension: query.dimension,
                window: query.window,
                windowStart: REPORT.windowStart,
                windowEnd: REPORT.windowEnd,
                available: true,
                rows: [{ value: 'blockchain-get-block', lastCallAt: '2026-12-09T17:59:00.000Z', ...FIGURES }],
                truncated: false
            })),
            isEndpointEnabled: vi.fn(async () => true),
            isAdmin: vi.fn(async (userId: string) => userId === adminCaller.userId)
        };
        tools = Object.fromEntries(buildMcpAiTools(deps, logger).map(tool => [tool.name, tool]));
    });

    it('builds both tools, named after the module and classified as internal reads', () => {
        expect(Object.keys(tools)).toEqual([AI_TOOL_NAMES.getUsage, AI_TOOL_NAMES.queryUsageBreakdown]);
        for (const tool of Object.values(tools)) {
            expect(tool.name).toMatch(AI_TOOL_NAME_PATTERN);
            expect(tool.name.startsWith('mcp-')).toBe(true);
            expect((tool.title ?? '').length).toBeGreaterThan(0);
            expect((tool.title ?? '').length).toBeLessThanOrEqual(60);
            expect(tool.capability).toMatchObject({ sideEffect: 'read', reversible: true, sensitivity: 'internal' });
            expect(tool.inputSchema.additionalProperties).toBe(false);
        }
    });

    /**
     * The breakdown returns tool names and client names an outside caller
     * chose. Guards against dropping the flag that makes the governor wrap
     * the result as data.
     */
    it('flags only the breakdown as surfacing untrusted content', () => {
        expect(tools[AI_TOOL_NAMES.getUsage].capability?.surfacesUntrustedContent).toBeUndefined();
        expect(tools[AI_TOOL_NAMES.queryUsageBreakdown].capability?.surfacesUntrustedContent).toBe(true);
    });

    it('refuses a signed-in caller who is not an administrator, without reading anything', async () => {
        for (const [name, input] of [[AI_TOOL_NAMES.getUsage, {}], [AI_TOOL_NAMES.queryUsageBreakdown, { dimension: 'tool' }]] as const) {
            const answer = await call(name, input, memberCaller);
            expect(answer).toMatchObject({ success: false, errorKind: 'denied' });
        }
        expect(deps.report).not.toHaveBeenCalled();
        expect(deps.breakdown).not.toHaveBeenCalled();
        expect(deps.isEndpointEnabled).not.toHaveBeenCalled();
    });

    it('allows an administrator, and a server-side call that has no signed-in caller', async () => {
        expect((await call(AI_TOOL_NAMES.getUsage, {}, adminCaller)).success).toBe(true);
        expect((await call(AI_TOOL_NAMES.getUsage, {})).success).toBe(true);
        expect(deps.isAdmin).toHaveBeenCalledTimes(1);
    });

    it('returns the usage report with the kill switch state, defaulting to 24 hours', async () => {
        const answer = await call(AI_TOOL_NAMES.getUsage, {}, adminCaller);
        expect(deps.report).toHaveBeenCalledWith('24h');
        expect(answer).toMatchObject({
            success: true, endpointEnabled: true, window: '24h', available: true, totals: FIGURES, groupsTruncated: false
        });
        expect((answer.groups as unknown[])).toHaveLength(1);
        await call(AI_TOOL_NAMES.getUsage, { window: '30d' }, adminCaller);
        expect(deps.report).toHaveBeenLastCalledWith('30d');
    });

    it('reports a switched-off endpoint, so zero calls are not mistaken for a quiet day', async () => {
        deps.isEndpointEnabled = vi.fn(async () => false);
        tools = Object.fromEntries(buildMcpAiTools(deps, logger).map(tool => [tool.name, tool]));
        expect((await call(AI_TOOL_NAMES.getUsage, {})).endpointEnabled).toBe(false);
    });

    it('refuses an unknown window with a message the model can correct from', async () => {
        const answer = await call(AI_TOOL_NAMES.getUsage, { window: '90d' }, adminCaller);
        expect(answer).toMatchObject({ success: false, errorKind: 'input' });
        expect(answer.error).toContain('24h, 7d, 30d');
        expect(deps.report).not.toHaveBeenCalled();
    });

    it('turns breakdown arguments into a checked query and echoes the filters applied', async () => {
        const answer = await call(AI_TOOL_NAMES.queryUsageBreakdown, {
            dimension: 'caller', window: '7d', groupId: ' mcp-users ', tool: 'blockchain-get-block', principalKind: 'user', outcome: 'failed', limit: 10
        }, adminCaller);
        expect(deps.breakdown).toHaveBeenCalledWith({
            dimension: 'caller', window: '7d', groupId: 'mcp-users', toolName: 'blockchain-get-block', principalKind: 'user', outcome: 'failed', limit: 10
        });
        expect(answer).toMatchObject({
            success: true,
            dimension: 'caller',
            filters: { groupId: 'mcp-users', tool: 'blockchain-get-block', principalKind: 'user', outcome: 'failed' },
            returned: 1,
            truncated: false
        });
    });

    it('applies the default window and limit, and no filters, when only a dimension is given', async () => {
        const answer = await call(AI_TOOL_NAMES.queryUsageBreakdown, { dimension: 'endpoint' });
        expect(deps.breakdown).toHaveBeenCalledWith({ dimension: 'endpoint', window: '24h', limit: 25 });
        expect(answer.filters).toEqual({});
    });

    it('refuses a missing or unknown dimension, an unknown filter value, and an out-of-range limit', async () => {
        const bad: Array<Record<string, unknown>> = [
            {},
            { dimension: 'email' },
            { dimension: 'tool', principalKind: 'admin' },
            { dimension: 'tool', outcome: 'ok' },
            { dimension: 'tool', limit: 0 },
            { dimension: 'tool', limit: 101 },
            { dimension: 'tool', limit: 2.5 },
            { dimension: 'tool', groupId: 42 },
            { dimension: 'tool', tool: 'x'.repeat(65) }
        ];
        for (const input of bad) {
            expect(await call(AI_TOOL_NAMES.queryUsageBreakdown, input, adminCaller)).toMatchObject({ success: false, errorKind: 'input' });
        }
        expect(deps.breakdown).not.toHaveBeenCalled();
    });

    it('refuses refusalCause combined with an outcome other than refused', async () => {
        expect(await call(AI_TOOL_NAMES.queryUsageBreakdown, { dimension: 'refusalCause', outcome: 'failed' })).toMatchObject({ success: false, errorKind: 'input' });
        expect((await call(AI_TOOL_NAMES.queryUsageBreakdown, { dimension: 'refusalCause', outcome: 'refused' })).success).toBe(true);
    });

    it('passes on an unreadable accounting table as available: false with its reason', async () => {
        deps.breakdown = vi.fn(async (query: IMcpUsageBreakdownQuery): Promise<IMcpUsageBreakdown> => ({
            dimension: query.dimension, window: query.window, windowStart: REPORT.windowStart, windowEnd: REPORT.windowEnd,
            available: false, unavailableReason: 'ClickHouse is not configured on this deployment, so MCP calls are not being counted.', rows: [], truncated: false
        }));
        tools = Object.fromEntries(buildMcpAiTools(deps, logger).map(tool => [tool.name, tool]));
        const answer = await call(AI_TOOL_NAMES.queryUsageBreakdown, { dimension: 'tool' });
        expect(answer).toMatchObject({ success: true, available: false, returned: 0 });
        expect(answer.unavailableReason).toContain('ClickHouse is not configured');
    });

    it('answers a generic failure and logs the cause when a dependency throws', async () => {
        deps.report = vi.fn(async () => { throw new Error('connection refused'); });
        tools = Object.fromEntries(buildMcpAiTools(deps, logger).map(tool => [tool.name, tool]));
        const answer = await call(AI_TOOL_NAMES.getUsage, {}, adminCaller);
        expect(answer).toMatchObject({ success: false, errorKind: 'failed' });
        expect(answer.error).not.toContain('connection refused');
        expect(logger.error).toHaveBeenCalled();
    });

    it('gives every input example values its own schema accepts', () => {
        for (const tool of Object.values(tools)) {
            const properties = tool.inputSchema.properties as unknown as Record<string, { enum?: unknown[] }>;
            for (const example of tool.inputExamples ?? []) {
                for (const [key, value] of Object.entries(example)) {
                    expect(Object.keys(properties)).toContain(key);
                    if (properties[key].enum) {
                        expect(properties[key].enum).toContain(value);
                    }
                }
            }
        }
    });
});

describe('registerMcpAiTools', () => {
    /**
     * Build a tool registry double that records what is on it.
     *
     * @returns The double and the map of registered tool names to provider ids.
     */
    function buildToolRegistry() {
        const registered = new Map<string, string>();
        const registry = {
            registerTool: vi.fn((tool: IAiTool, providerId: string) => {
                if (registered.has(tool.name)) {
                    throw new Error(`duplicate tool ${tool.name}`);
                }
                registered.set(tool.name, providerId);
            }),
            unregisterTool: vi.fn((name: string) => { registered.delete(name); })
        };
        return { registry, registered };
    }

    /** Dependencies that are never called, since registration runs no handler. */
    const idleDeps: IMcpAiToolDependencies = {
        report: vi.fn(), breakdown: vi.fn(), isEndpointEnabled: vi.fn(), isAdmin: vi.fn()
    };

    it('registers both tools under the module id once the AI tool registry is published', () => {
        const services = createMockServiceRegistry();
        const { registry, registered } = buildToolRegistry();
        registerMcpAiTools(services, idleDeps, buildLogger());
        expect(registered.size).toBe(0);
        services.register('ai-tools', registry);
        expect([...registered.entries()]).toEqual([[AI_TOOL_NAMES.getUsage, 'mcp'], [AI_TOOL_NAMES.queryUsageBreakdown, 'mcp']]);
    });

    /**
     * The registry throws on a duplicate name. Guards the unregister-first
     * step that lets the tools be registered again when the registry returns.
     */
    it('registers again without a duplicate-name failure when the registry is republished', () => {
        const services = createMockServiceRegistry();
        const { registry, registered } = buildToolRegistry();
        const logger = buildLogger();
        registerMcpAiTools(services, idleDeps, logger);
        services.register('ai-tools', registry);
        services.unregister('ai-tools');
        services.register('ai-tools', registry);
        expect(registered.size).toBe(2);
        expect(logger.error).not.toHaveBeenCalled();
    });

    it('stops registering once its disposer is called', () => {
        const services = createMockServiceRegistry();
        const { registry, registered } = buildToolRegistry();
        const dispose = registerMcpAiTools(services, idleDeps, buildLogger());
        dispose();
        services.register('ai-tools', registry);
        expect(registered.size).toBe(0);
    });
});
