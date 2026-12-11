/**
 * @fileoverview Tests for MCP tool exposure: default-hidden, per-group grants,
 * restricted tools and the group setting that allows them, the IP allowlist,
 * secret scrubbing flags, capability-fingerprint staleness, and what is served.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { IAiTool, IAiToolCapability, IAiToolInfo, IDatabaseService } from '@/types';
import { MCP_ANONYMOUS_GROUP_ID, MCP_USERS_GROUP_ID } from '@/types';
import { createMockDatabaseService } from '../../../tests/vitest/mocks/database-service.js';
import { MCP_TOOL_APPROVALS_COLLECTION, McpToolExposureError, McpToolExposureService, chargedRoute } from '../services/mcp-tool-exposure.service.js';
import { McpGroupPolicyService, defaultGroupPolicy } from '../services/McpGroupPolicyService.js';

/** A read-only, internal tool the floor accepts. */
const READ_CAP: IAiToolCapability = { sideEffect: 'read', reversible: true, sensitivity: 'internal' };

/** A read-only tool whose data is public, which the anonymous floor accepts. */
const PUBLIC_CAP: IAiToolCapability = { sideEffect: 'read', reversible: true, sensitivity: 'public' };

/** A read-only tool returning secret data, which the floor restricts. */
const SECRET_CAP: IAiToolCapability = { sideEffect: 'read', reversible: true, sensitivity: 'secret' };

/** Groups the stub group service knows about. */
const KNOWN_GROUPS = [MCP_USERS_GROUP_ID, 'admin', 'ops'];

/** An MCP user who is in no other group. */
const MEMBER = { groups: [MCP_USERS_GROUP_ID] };

/** An MCP user who is also an admin. */
const ADMIN_MEMBER = { groups: [MCP_USERS_GROUP_ID, 'admin'], ip: '203.0.113.7' };

/**
 * Build a tool with the given name and capability.
 *
 * @param name - Tool name.
 * @param capability - Declared capability, or undefined for an unclassified tool.
 * @returns The tool.
 */
function tool(name: string, capability: IAiToolCapability | undefined): IAiTool {
    return {
        name,
        description: `${name} description`,
        inputSchema: { type: 'object', properties: {} },
        capability,
        handler: async () => null
    };
}

/**
 * Build a registry stub over a mutable tool list, all enabled unless listed.
 *
 * @param tools - The registered tools.
 * @param disabled - Names switched off in the registry.
 * @param providers - Owner id per tool name, so ordering by owner can be tested; unlisted tools belong to `test`.
 * @returns A registry with the methods the service calls.
 */
function registry(tools: IAiTool[], disabled: string[] = [], providers: Record<string, string> = {}) {
    return {
        listToolInfo: vi.fn((): IAiToolInfo[] => tools.map(t => ({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
            capability: t.capability,
            enabled: !disabled.includes(t.name),
            provider: providers[t.name] ?? 'test'
        }))),
        getEnabledTools: vi.fn(() => tools.filter(t => !disabled.includes(t.name))),
        getTool: vi.fn((name: string) => tools.find(t => t.name === name))
    } as any;
}

/** A group service stub that knows {@link KNOWN_GROUPS}. */
const userGroups = {
    getGroup: vi.fn(async (id: string) => (KNOWN_GROUPS.includes(id) ? { id, name: id, description: '', system: false } : null)),
    listGroups: vi.fn(async () => KNOWN_GROUPS.map(id => ({ id, name: id, description: '', system: false })))
} as any;

/** A silent logger. */
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), child: vi.fn() } as any;

/**
 * Build the exposure service and the policy service it reads, over one database.
 *
 * @param disabled - Names switched off in the registry.
 * @param providers - Owner id per tool name.
 */
function build(database: IDatabaseService, tools: IAiTool[], disabled: string[] = [], providers: Record<string, string> = {}) {
    const policies = new McpGroupPolicyService(database, userGroups, logger);
    const exposure = new McpToolExposureService(database, registry(tools, disabled, providers), policies, logger);
    return { exposure, policies };
}

/** Store a group policy change through the policy service. */
async function setPolicy(policies: McpGroupPolicyService, groupId: string, patch: Parameters<McpGroupPolicyService['preview']>[1]): Promise<void> {
    const { next } = await policies.preview(groupId, patch);
    await policies.save(next, 'admin-1');
}

describe('McpToolExposureService', () => {
    let tools: IAiTool[];
    let database: IDatabaseService;

    beforeEach(() => {
        tools = [
            tool('chain-lookup', READ_CAP),
            tool('log-reader', SECRET_CAP),
            tool('broadcast', { sideEffect: 'external', reversible: true, sensitivity: 'public' }),
            tool('unclassified', undefined)
        ];
        database = createMockDatabaseService();
    });

    it('serves nothing until an admin approves a tool', async () => {
        const { exposure } = build(database, tools);
        expect(await exposure.getServedTools(MEMBER)).toEqual([]);
        const rows = await exposure.listExposures();
        expect(rows.every(row => row.grants.length === 0 && !row.served)).toBe(true);
    });

    it('serves a tool approved for mcp-users to every MCP user', async () => {
        const { exposure } = build(database, tools);
        await exposure.setExposure('chain-lookup', MCP_USERS_GROUP_ID, true, 'admin-1');
        const served = await exposure.getServedTools(MEMBER);
        expect(served.map(entry => entry.tool.name)).toEqual(['chain-lookup']);
        expect(served[0]).toMatchObject({ restricted: false, scrubSecrets: false });
    });

    it('serves a tool approved for another group only to members of that group', async () => {
        const { exposure } = build(database, tools);
        await exposure.setExposure('chain-lookup', 'admin', true, 'admin-1');
        expect(await exposure.getServedTools(MEMBER)).toEqual([]);
        expect((await exposure.getServedTools(ADMIN_MEMBER)).map(entry => entry.tool.name)).toEqual(['chain-lookup']);
    });

    it.each(['log-reader', 'broadcast', 'unclassified'])('never grants restricted tool %s to mcp-users', async (name) => {
        const { exposure } = build(database, tools);
        await expect(exposure.setExposure(name, MCP_USERS_GROUP_ID, true, 'admin-1')).rejects.toMatchObject({ status: 400 });
    });

    it('refuses a restricted tool for a group that does not allow restricted tools', async () => {
        const { exposure } = build(database, tools);
        await expect(exposure.setExposure('log-reader', 'admin', true, 'admin-1')).rejects.toBeInstanceOf(McpToolExposureError);
    });

    it('grants and serves a restricted tool once the group allows restricted tools', async () => {
        const { exposure, policies } = build(database, tools);
        await setPolicy(policies, 'admin', { allowRestrictedTools: true });
        await exposure.setExposure('log-reader', 'admin', true, 'admin-1');
        const served = await exposure.getServedTools(ADMIN_MEMBER);
        expect(served).toEqual([expect.objectContaining({ restricted: true })]);
        expect(served[0].tool.name).toBe('log-reader');
    });

    it('stops serving a restricted grant as soon as the group stops allowing restricted tools', async () => {
        const { exposure, policies } = build(database, tools);
        await setPolicy(policies, 'admin', { allowRestrictedTools: true });
        await exposure.setExposure('log-reader', 'admin', true, 'admin-1');
        await setPolicy(policies, 'admin', { allowRestrictedTools: false });
        expect(await exposure.getServedTools(ADMIN_MEMBER)).toEqual([]);
    });

    it('removes a restricted grant when the group stops allowing restricted tools while it is written', async () => {
        const { exposure, policies } = build(database, tools);
        await setPolicy(policies, 'admin', { allowRestrictedTools: true });
        const allowing = await policies.getPolicies(0);
        vi.spyOn(policies, 'getPolicies').mockResolvedValueOnce(allowing).mockResolvedValueOnce(new Map());
        await expect(exposure.setExposure('log-reader', 'admin', true, 'admin-1')).rejects.toMatchObject({ status: 409 });
        expect((await exposure.listExposures()).find(row => row.name === 'log-reader')?.grants).toEqual([]);
    });

    it('withdraws only the restricted grants of one group', async () => {
        const { exposure, policies } = build(database, tools);
        await setPolicy(policies, 'admin', { allowRestrictedTools: true });
        await exposure.setExposure('log-reader', 'admin', true, 'admin-1');
        await exposure.setExposure('chain-lookup', 'admin', true, 'admin-1');
        expect(await exposure.withdrawRestrictedGrants('admin', 'admin-1')).toBe(1);
        const rows = await exposure.listExposures();
        expect(rows.find(row => row.name === 'log-reader')?.grants).toEqual([]);
        expect(rows.find(row => row.name === 'chain-lookup')?.grants.map(grant => grant.groupId)).toEqual(['admin']);
    });

    it('serves a group grant only from an address on the group\'s allowlist', async () => {
        const { exposure, policies } = build(database, tools);
        await setPolicy(policies, 'admin', { ipAllowlistEnabled: true, ipAllowlist: ['203.0.113.0/24'] });
        await exposure.setExposure('chain-lookup', 'admin', true, 'admin-1');
        expect(await exposure.getServedTools({ groups: ADMIN_MEMBER.groups, ip: '203.0.113.7' })).toHaveLength(1);
        expect(await exposure.getServedTools({ groups: ADMIN_MEMBER.groups, ip: '::ffff:203.0.113.7' })).toHaveLength(1);
        expect(await exposure.getServedTools({ groups: ADMIN_MEMBER.groups, ip: '198.51.100.1' })).toEqual([]);
        expect(await exposure.getServedTools({ groups: ADMIN_MEMBER.groups })).toEqual([]);
    });

    it('still serves a tool another group grants without an allowlist', async () => {
        const { exposure, policies } = build(database, tools);
        await setPolicy(policies, 'admin', { ipAllowlistEnabled: true, ipAllowlist: ['203.0.113.0/24'] });
        await exposure.setExposure('chain-lookup', 'admin', true, 'admin-1');
        await exposure.setExposure('chain-lookup', MCP_USERS_GROUP_ID, true, 'admin-1');
        expect(await exposure.getServedTools({ groups: ADMIN_MEMBER.groups, ip: '198.51.100.1' })).toHaveLength(1);
    });

    it('scrubs a tool when any group serving it asks for scrubbing', async () => {
        const { exposure, policies } = build(database, tools);
        await setPolicy(policies, 'admin', { scrubSecrets: true });
        await exposure.setExposure('chain-lookup', 'admin', true, 'admin-1');
        await exposure.setExposure('chain-lookup', MCP_USERS_GROUP_ID, true, 'admin-1');
        expect((await exposure.getServedTools(ADMIN_MEMBER))[0].scrubSecrets).toBe(true);
        expect((await exposure.getServedTools(MEMBER))[0].scrubSecrets).toBe(false);
    });

    it('does not count a grant left on a deleted group as served', async () => {
        const { exposure } = build(database, tools);
        await exposure.setExposure('chain-lookup', 'ops', true, 'admin-1');
        userGroups.listGroups.mockResolvedValueOnce(KNOWN_GROUPS.filter(id => id !== 'ops').map(id => ({ id, name: id, description: '', system: false })));
        const row = (await exposure.listExposures()).find(entry => entry.name === 'chain-lookup');
        expect(row).toMatchObject({ served: false, grants: [expect.objectContaining({ groupId: 'ops', served: false })] });
    });

    it('does not carry a deleted group\'s grants or settings over to a new group with the same id', async () => {
        const { exposure, policies } = build(database, tools);
        await setPolicy(policies, 'ops', { allowRestrictedTools: true, scrubSecrets: true });
        await exposure.setExposure('log-reader', 'ops', true, 'admin-1');
        await exposure.setExposure('chain-lookup', 'ops', true, 'admin-1');
        await exposure.setExposure('chain-lookup', MCP_USERS_GROUP_ID, true, 'admin-1');

        // What the http.groupDeleted handler does when 'ops' is deleted. The
        // stub group service still knows 'ops', which stands in for an admin
        // creating a new group under the same id afterwards.
        expect(await exposure.withdrawGroupGrants('ops')).toBe(2);
        expect(await policies.deleteForGroup('ops')).toBe(true);

        const recreated = { groups: [MCP_USERS_GROUP_ID, 'ops'] };
        const served = await exposure.getServedTools(recreated);
        expect(served.map(entry => entry.tool.name)).toEqual(['chain-lookup']);
        expect(served[0].scrubSecrets).toBe(false);
        expect(policies.policyFor(await policies.getPolicies(0), 'ops')).toMatchObject({ allowRestrictedTools: false, scrubSecrets: false });
    });

    it('answers 404 for an unregistered tool or an unknown group', async () => {
        const { exposure } = build(database, tools);
        await expect(exposure.setExposure('missing', MCP_USERS_GROUP_ID, true, 'admin-1')).rejects.toMatchObject({ status: 404 });
        await expect(exposure.setExposure('chain-lookup', 'no-such-group', true, 'admin-1')).rejects.toMatchObject({ status: 404 });
    });

    it('stops serving a tool whose capability changed after approval, until re-approved', async () => {
        const { exposure } = build(database, tools);
        await exposure.setExposure('chain-lookup', MCP_USERS_GROUP_ID, true, 'admin-1');

        tools[0] = tool('chain-lookup', { ...READ_CAP, surfacesUntrustedContent: true });
        const changed = build(database, tools).exposure;
        expect(await changed.getServedTools(MEMBER)).toEqual([]);
        const row = (await changed.listExposures()).find(r => r.name === 'chain-lookup');
        expect(row).toMatchObject({ stale: true, served: false });
        expect(row?.grants[0]).toMatchObject({ groupId: MCP_USERS_GROUP_ID, stale: true, served: false });

        await changed.setExposure('chain-lookup', MCP_USERS_GROUP_ID, true, 'admin-1');
        expect((await changed.getServedTools(MEMBER)).map(entry => entry.tool.name)).toEqual(['chain-lookup']);
    });

    it('does not serve an approved tool that is disabled in the registry', async () => {
        const { exposure } = build(database, tools);
        await exposure.setExposure('chain-lookup', MCP_USERS_GROUP_ID, true, 'admin-1');
        const disabled = build(database, tools, ['chain-lookup']).exposure;
        expect(await disabled.getServedTools(MEMBER)).toEqual([]);
    });

    it('ignores approvals stored before grants were per group', async () => {
        await database.getCollection(MCP_TOOL_APPROVALS_COLLECTION).insertOne({ toolName: 'chain-lookup', fingerprint: 'x', approvedAt: new Date() } as any);
        const { exposure } = build(database, tools);
        expect(await exposure.getServedTools(MEMBER)).toEqual([]);
    });

    it('lists tools grouped by owner, then by name', async () => {
        const providers = { 'chain-lookup': 'trp-b', 'log-reader': 'core', 'broadcast': 'trp-b', 'unclassified': 'core' };
        const { exposure } = build(database, tools, [], providers);
        const rows = await exposure.listExposures();
        expect(rows.map(row => `${row.provider}/${row.name}`)).toEqual([
            'core/log-reader',
            'core/unclassified',
            'trp-b/broadcast',
            'trp-b/chain-lookup'
        ]);
    });

    describe('explainWithheld', () => {
        it('names an unregistered tool and a tool switched off in the registry', async () => {
            const { exposure } = build(database, tools, ['chain-lookup']);
            expect(await exposure.explainWithheld('missing', MEMBER)).toBe('not-registered');
            expect(await exposure.explainWithheld('chain-lookup', MEMBER)).toBe('disabled');
        });

        it('names a tool none of the caller\'s groups was granted', async () => {
            const { exposure } = build(database, tools);
            await exposure.setExposure('chain-lookup', 'admin', true, 'admin-1');
            expect(await exposure.explainWithheld('chain-lookup', MEMBER)).toBe('not-granted');
        });

        it('names a grant made before the tool\'s capability changed', async () => {
            const { exposure } = build(database, tools);
            await exposure.setExposure('chain-lookup', MCP_USERS_GROUP_ID, true, 'admin-1');
            tools[0] = tool('chain-lookup', { ...READ_CAP, surfacesUntrustedContent: true });
            expect(await build(database, tools).exposure.explainWithheld('chain-lookup', MEMBER)).toBe('stale-grant');
        });

        it('names a restricted grant whose group no longer allows restricted tools', async () => {
            const { exposure, policies } = build(database, tools);
            await setPolicy(policies, 'admin', { allowRestrictedTools: true });
            await exposure.setExposure('log-reader', 'admin', true, 'admin-1');
            // Switch the setting off without the withdrawal the admin API runs,
            // so the grant is still stored and only the policy refuses it.
            await setPolicy(policies, 'admin', { allowRestrictedTools: false });
            expect(await exposure.explainWithheld('log-reader', ADMIN_MEMBER)).toBe('restricted-not-allowed');
        });

        it('names an address outside the granting group\'s IP allowlist', async () => {
            const { exposure, policies } = build(database, tools);
            await setPolicy(policies, 'admin', { allowRestrictedTools: true, ipAllowlistEnabled: true, ipAllowlist: ['203.0.113.0/24'] });
            await exposure.setExposure('log-reader', 'admin', true, 'admin-1');
            const outside = { groups: ADMIN_MEMBER.groups, ip: '2605:59c8:3dba:3108::1' };
            expect(await exposure.getServedTools(outside)).toEqual([]);
            expect(await exposure.explainWithheld('log-reader', outside)).toBe('ip-not-allowed');
        });

        it('returns null for a tool that is served', async () => {
            const { exposure } = build(database, tools);
            await exposure.setExposure('chain-lookup', MCP_USERS_GROUP_ID, true, 'admin-1');
            expect(await exposure.explainWithheld('chain-lookup', MEMBER)).toBeNull();
        });
    });

    it('withdraws an approval for one group and leaves the others', async () => {
        const { exposure } = build(database, tools);
        await exposure.setExposure('chain-lookup', MCP_USERS_GROUP_ID, true, 'admin-1');
        await exposure.setExposure('chain-lookup', 'admin', true, 'admin-1');
        await exposure.setExposure('chain-lookup', MCP_USERS_GROUP_ID, false, 'admin-1');
        expect(await exposure.getServedTools(MEMBER)).toEqual([]);
        expect(await exposure.getServedTools(ADMIN_MEMBER)).toHaveLength(1);
    });

    describe('anonymous group', () => {
        /** The audience every request without credentials has. */
        const ANONYMOUS = { groups: [MCP_ANONYMOUS_GROUP_ID], ip: '203.0.113.7' };

        it('accepts a grant of a public read tool and serves it to anonymous callers, charged to anonymous', async () => {
            tools.push(tool('network-stats', PUBLIC_CAP));
            const { exposure } = build(database, tools);
            await exposure.setExposure('network-stats', MCP_ANONYMOUS_GROUP_ID, true, 'admin-1');
            const served = await exposure.getServedTools(ANONYMOUS);
            expect(served.map(entry => entry.tool.name)).toEqual(['network-stats']);
            expect(served[0].chargedGroup.groupId).toBe(MCP_ANONYMOUS_GROUP_ID);
            expect(served[0].chargedGroup.limits.callsPerDayGroup).not.toBeNull();
        });

        it('refuses to grant an internal tool to anonymous, although mcp-users may hold it', async () => {
            const { exposure } = build(database, tools);
            await expect(exposure.setExposure('chain-lookup', MCP_ANONYMOUS_GROUP_ID, true, 'admin-1')).rejects.toMatchObject({ status: 400 });
            await expect(exposure.setExposure('chain-lookup', MCP_USERS_GROUP_ID, true, 'admin-1')).resolves.toBeTruthy();
        });

        it('stops serving an anonymous grant once its tool is no longer public', async () => {
            tools.push(tool('network-stats', PUBLIC_CAP));
            const { exposure } = build(database, tools);
            await exposure.setExposure('network-stats', MCP_ANONYMOUS_GROUP_ID, true, 'admin-1');
            // Reclassifying the tool changes its capability fingerprint, so the
            // grant goes stale; the anonymous floor would withhold it even if
            // the fingerprint ignored sensitivity.
            const reclassified = build(database, tools.map(t => (t.name === 'network-stats' ? { ...t, capability: READ_CAP } : t))).exposure;
            expect(await reclassified.getServedTools(ANONYMOUS)).toEqual([]);
            expect(await reclassified.explainWithheld('network-stats', ANONYMOUS)).toMatch(/stale-grant|not-public/);
        });

        it('lists anonymous among the groups a grant can reach on the admin page', async () => {
            tools.push(tool('network-stats', PUBLIC_CAP));
            const { exposure } = build(database, tools);
            await exposure.setExposure('network-stats', MCP_ANONYMOUS_GROUP_ID, true, 'admin-1');
            const row = (await exposure.listExposures()).find(entry => entry.name === 'network-stats');
            expect(row?.anonymousIneligibleReason).toBeNull();
            expect(row?.grants).toEqual([expect.objectContaining({ groupId: MCP_ANONYMOUS_GROUP_ID, served: true })]);
            expect((await exposure.listExposures()).find(entry => entry.name === 'chain-lookup')?.anonymousIneligibleReason).toMatch(/public/);
        });
    });

    describe('group switch', () => {
        it('stops serving a switched-off group\'s grants and names group-disabled', async () => {
            const { exposure, policies } = build(database, tools);
            await exposure.setExposure('chain-lookup', 'admin', true, 'admin-1');
            await setPolicy(policies, 'admin', { enabled: false });
            expect(await exposure.getServedTools(ADMIN_MEMBER)).toEqual([]);
            expect(await exposure.explainWithheld('chain-lookup', ADMIN_MEMBER)).toBe('group-disabled');
        });

        it('keeps serving through another group that is still on', async () => {
            const { exposure, policies } = build(database, tools);
            await exposure.setExposure('chain-lookup', 'admin', true, 'admin-1');
            await exposure.setExposure('chain-lookup', MCP_USERS_GROUP_ID, true, 'admin-1');
            await setPolicy(policies, 'admin', { enabled: false });
            const served = await exposure.getServedTools(ADMIN_MEMBER);
            expect(served).toHaveLength(1);
            expect(served[0].chargedGroup.groupId).toBe(MCP_USERS_GROUP_ID);
        });
    });

    describe('chargedRoute', () => {
        /** A policy for a group with the given per-caller limits. */
        function policy(groupId: string, perDay: number | null, perMinute: number | null) {
            return { ...defaultGroupPolicy(groupId), limits: { callsPerMinutePerCaller: perMinute, callsPerDayPerCaller: perDay, callsPerDayGroup: null } };
        }

        it('charges the most generous group: no day limit beats any day limit', () => {
            expect(chargedRoute([policy('mcp-users', 100, null), policy('pro', null, null)]).groupId).toBe('pro');
        });

        it('breaks a day-limit tie on the minute limit, then on the group id', () => {
            expect(chargedRoute([policy('b', 100, 10), policy('a', 100, 20)]).groupId).toBe('a');
            expect(chargedRoute([policy('b', 100, 20), policy('a', 100, 20)]).groupId).toBe('a');
        });
    });
});
