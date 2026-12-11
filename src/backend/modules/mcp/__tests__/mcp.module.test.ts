/**
 * @fileoverview Lifecycle tests for the MCP module: metadata, init/run phase
 * separation, MCP group creation, menu registration, and route mounting.
 */

import { describe, it, expect, vi } from 'vitest';
import { MCP_USERS_GROUP_ID } from '@/types';
import { createMockDatabaseService } from '../../../tests/vitest/mocks/database-service.js';
import { McpModule, type IMcpModuleDependencies } from '../index.js';
import { MCP_TOOL_APPROVALS_COLLECTION } from '../services/mcp-tool-exposure.service.js';
import { MCP_GROUP_POLICIES_COLLECTION } from '../services/McpGroupPolicyService.js';
import { SecretScrubber } from '../../../lib/SecretScrubber.js';

/**
 * Build the collaborators the module needs, with spies on every integration
 * point the tests assert against.
 *
 * @param groupExists - Whether the MCP group already exists.
 * @returns Mock dependencies for `init()`.
 */
function createDeps(groupExists = false): IMcpModuleDependencies & {
    app: { use: ReturnType<typeof vi.fn>; all: ReturnType<typeof vi.fn>; get: ReturnType<typeof vi.fn> };
    database: ReturnType<typeof createMockDatabaseService>;
} {
    return {
        database: createMockDatabaseService(),
        app: { use: vi.fn(), all: vi.fn(), get: vi.fn() } as any,
        menuService: { create: vi.fn(async () => ({})) } as any,
        governor: { invoke: vi.fn(), recordServerToolInvocation: vi.fn() },
        toolRegistry: { listToolInfo: vi.fn(() => []), getEnabledTools: vi.fn(() => []), getTool: vi.fn() } as any,
        tokenVerifier: { verify: vi.fn(async () => null) },
        connectedApps: { listForUser: vi.fn(), listAll: vi.fn(), revoke: vi.fn(), revokeAllForUser: vi.fn(), hasGrant: vi.fn(), recordUse: vi.fn() },
        userGroups: {
            getGroup: vi.fn(async () => (groupExists ? { id: MCP_USERS_GROUP_ID } : null)),
            createGroup: vi.fn(async () => ({})),
            getMembers: vi.fn(async () => ({ userIds: [], total: 0 })),
            listGroups: vi.fn(async () => [])
        } as any,
        hookRegistry: { register: vi.fn(() => () => undefined), invoke: vi.fn() } as any,
        secretScrubber: new SecretScrubber([]),
        resolveEndUser: vi.fn(async () => null),
        accountDirectory: { getAccountsByIds: vi.fn(async () => []) },
        anonymousKeySalt: 'test-salt',
        serviceRegistry: { get: vi.fn(() => undefined), watch: vi.fn(() => () => undefined) } as any,
        endpoint: {
            resourceUrl: 'https://tronrelic.test/mcp',
            resourceMetadataUrl: 'https://tronrelic.test/.well-known/oauth-protected-resource/mcp',
            serverCardUrl: 'https://tronrelic.test/mcp/server-card',
            legacyServerCardUrl: 'https://tronrelic.test/mcp/public/server-card',
            ardManifestUrl: 'https://tronrelic.test/.well-known/ard.json',
            aiCatalogUrl: 'https://tronrelic.test/.well-known/ai-catalog.json',
            issuer: 'https://tronrelic.test',
            siteHost: 'tronrelic.test'
        }
    } as any;
}

describe('McpModule', () => {
    it('exposes correct metadata', () => {
        const module = new McpModule();
        expect(module.metadata.id).toBe('mcp');
        expect(module.metadata.name).toBe('MCP');
        expect(module.metadata.version).toBe('1.7.0');
    });

    it('init() builds services without mounting routes or touching groups', async () => {
        const module = new McpModule();
        const deps = createDeps();
        await module.init(deps);
        expect(deps.app.use).not.toHaveBeenCalled();
        expect(deps.app.all).not.toHaveBeenCalled();
        expect(deps.app.get).not.toHaveBeenCalled();
        expect(deps.userGroups.createGroup).not.toHaveBeenCalled();
    });

    it('run() before init() throws', async () => {
        const module = new McpModule();
        await expect(module.run()).rejects.toThrow();
    });

    it('stop() drains the accounting meter on shutdown, and is safe before init() and when called twice', async () => {
        await expect(new McpModule().stop()).resolves.toBeUndefined();
        const insert = vi.fn(async () => undefined);
        const module = new McpModule();
        const deps = { ...createDeps(true), clickhouse: { insert } as any };
        await module.init(deps);
        await module.run();
        (module as any).meter.recordWithheld({ endpoint: 'oauth', principalKind: 'anonymous', principalId: 'net-a', groups: ['anonymous'] }, 'tool', 'not-granted');
        await module.stop();
        await module.stop();
        expect(insert).toHaveBeenCalledTimes(1);
    });

    it('run() mounts the endpoint, the discovery paths, the Server Card, the ARD manifest at both paths, and the admin API', async () => {
        const module = new McpModule();
        const deps = createDeps();
        await module.init(deps);
        await module.run();
        expect(deps.app.all).toHaveBeenCalledWith('/mcp', expect.any(Function));
        expect(deps.app.all).toHaveBeenCalledWith('/mcp/server-card', expect.any(Function));
        expect(deps.app.all).toHaveBeenCalledWith('/mcp/public/server-card', expect.any(Function));
        expect(deps.app.all).toHaveBeenCalledWith('/.well-known/ard.json', expect.any(Function));
        expect(deps.app.all).toHaveBeenCalledWith('/.well-known/ai-catalog.json', expect.any(Function));
        expect(deps.app.get).toHaveBeenCalledWith('/.well-known/oauth-protected-resource/mcp', expect.any(Function));
        expect(deps.app.get).toHaveBeenCalledWith('/.well-known/oauth-protected-resource', expect.any(Function));
        expect(deps.app.use).toHaveBeenCalledWith('/api/admin/mcp', expect.any(Function));
    });

    /**
     * Guards the removal of the anonymous-only endpoint: `/mcp/public` must
     * not come back as an MCP endpoint, while the Server Card's earlier
     * address beneath it stays served as a document.
     */
    it('run() mounts no MCP endpoint at /mcp/public', async () => {
        const module = new McpModule();
        const deps = createDeps();
        await module.init(deps);
        await module.run();
        const mounted = deps.app.all.mock.calls.map((call: unknown[]) => call[0]);
        expect(mounted).not.toContain('/mcp/public');
        expect(mounted).toContain('/mcp/public/server-card');
    });

    it('registers the usage AI tools in run(), not init(), whenever the AI tool registry is available', async () => {
        const module = new McpModule();
        const deps = createDeps(true);
        const registered: string[] = [];
        const aiToolRegistry = {
            unregisterTool: vi.fn(),
            registerTool: vi.fn((tool: { name: string }, providerId: string) => { registered.push(`${providerId}:${tool.name}`); })
        };
        deps.serviceRegistry = {
            get: vi.fn(() => undefined),
            watch: vi.fn((name: string, handlers: { onAvailable: (service: unknown) => void }) => {
                if (name === 'ai-tools') {
                    handlers.onAvailable(aiToolRegistry);
                }
                return () => undefined;
            })
        } as any;
        await module.init(deps);
        expect(deps.serviceRegistry.watch).not.toHaveBeenCalled();
        await module.run();
        expect(registered).toEqual(['mcp:mcp-get-usage', 'mcp:mcp-query-usage-breakdown']);
    });

    it('run() serves the Server Card and its earlier alias with one handler, so the two cannot differ', async () => {
        const module = new McpModule();
        const deps = createDeps();
        await module.init(deps);
        await module.run();
        const handlerFor = (path: string) => deps.app.all.mock.calls.find((call: unknown[]) => call[0] === path)?.[1];
        expect(handlerFor('/mcp/server-card')).toBeDefined();
        expect(handlerFor('/mcp/public/server-card')).toBe(handlerFor('/mcp/server-card'));
    });

    it('run() creates the MCP group when it is missing', async () => {
        const module = new McpModule();
        const deps = createDeps(false);
        await module.init(deps);
        await module.run();
        expect(deps.userGroups.createGroup).toHaveBeenCalledWith(expect.objectContaining({ id: MCP_USERS_GROUP_ID }));
    });

    it('run() leaves an existing MCP group alone', async () => {
        const module = new McpModule();
        const deps = createDeps(true);
        await module.init(deps);
        await module.run();
        expect(deps.userGroups.createGroup).not.toHaveBeenCalled();
    });

    it('registers its http.groupDeleted handler in run(), not init()', async () => {
        const module = new McpModule();
        const deps = createDeps(true);
        await module.init(deps);
        expect(deps.hookRegistry.register).not.toHaveBeenCalled();
        await module.run();
        expect(deps.hookRegistry.register).toHaveBeenCalledWith(
            'core',
            expect.objectContaining({ id: 'http.groupDeleted' }),
            expect.any(Function),
            expect.anything()
        );
    });

    it('feeds the accounting meter from ai.toolInvoked, registered in run()', async () => {
        const module = new McpModule();
        const deps = createDeps(true);
        await module.init(deps);
        expect(deps.hookRegistry.register).not.toHaveBeenCalled();
        await module.run();
        expect(deps.hookRegistry.register).toHaveBeenCalledWith(
            'core',
            expect.objectContaining({ id: 'ai.toolInvoked' }),
            expect.any(Function),
            expect.anything()
        );
    });

    it('declares the pool notification for admins in run() when the notifications service is published', async () => {
        const module = new McpModule();
        const registerCategory = vi.fn(() => () => undefined);
        const registerContentType = vi.fn(() => () => undefined);
        const deps = createDeps(true);
        deps.serviceRegistry = {
            get: vi.fn((name: string) => (name === 'notifications' ? { registerCategory, notify: vi.fn(async () => ({})) } : name === 'content-types' ? { register: registerContentType } : undefined)),
            watch: vi.fn(() => () => undefined)
        } as any;
        await module.init(deps);
        expect(registerCategory).not.toHaveBeenCalled();
        await module.run();
        expect(registerCategory).toHaveBeenCalledWith(expect.objectContaining({ id: 'mcp.pool-exhausted', defaultAudience: { groups: ['admin'] } }));
        expect(registerContentType).toHaveBeenCalledWith(expect.objectContaining({ typeId: 'mcp:pool-exhausted' }), 'mcp');
    });

    it('removes a deleted group\'s grants and settings when http.groupDeleted fires', async () => {
        const module = new McpModule();
        const deps = createDeps(true);
        await module.init(deps);
        await module.run();
        deps.database.getCollectionData(MCP_TOOL_APPROVALS_COLLECTION).push(
            { toolName: 'chain-lookup', groupId: 'ops', fingerprint: 'x', approvedAt: new Date() },
            { toolName: 'chain-lookup', groupId: MCP_USERS_GROUP_ID, fingerprint: 'x', approvedAt: new Date() }
        );
        deps.database.getCollectionData(MCP_GROUP_POLICIES_COLLECTION).push(
            { groupId: 'ops', allowRestrictedTools: true, scrubSecrets: false, ipAllowlistEnabled: false, ipAllowlist: [] }
        );
        const registration = (deps.hookRegistry.register as ReturnType<typeof vi.fn>).mock.calls
            .find(call => (call[1] as { id: string }).id === 'http.groupDeleted');
        await registration![2]({ groupId: 'ops' });
        expect(deps.database.getCollectionData(MCP_TOOL_APPROVALS_COLLECTION).map((doc: { groupId: string }) => doc.groupId)).toEqual([MCP_USERS_GROUP_ID]);
        expect(deps.database.getCollectionData(MCP_GROUP_POLICIES_COLLECTION)).toEqual([]);
    });

    it('run() registers the admin nav item and admin-gated tabs including Database and Logs', async () => {
        const module = new McpModule();
        const deps = createDeps();
        await module.init(deps);
        await module.run();
        const calls = (deps.menuService.create as ReturnType<typeof vi.fn>).mock.calls.map(call => call[0]);
        expect(calls).toContainEqual(expect.objectContaining({ namespace: 'main', url: '/system/mcp' }));
        const tabs = calls.filter(node => node.namespace === 'mcp');
        expect(tabs.map(node => node.url)).toEqual(expect.arrayContaining([
            '/system/mcp?tab=database',
            '/system/mcp?tab=logs'
        ]));
        expect(tabs.every(node => node.requiresAdmin === true)).toBe(true);
    });
});
