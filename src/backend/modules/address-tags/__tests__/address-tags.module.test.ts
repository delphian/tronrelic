/**
 * @fileoverview Lifecycle tests for the address-tags module: metadata,
 * init/run phase separation, registry publication, and gated router mounting.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createMockDatabaseService } from '../../../tests/vitest/mocks/database-service.js';
import { AddressTagsModule } from '../index.js';
import { AddressTagService } from '../services/address-tag.service.js';
import { requireAdmin } from '../../../api/middleware/admin-auth.js';
import { requireLogin } from '../../../api/middleware/require-login.js';

/**
 * Build the minimal collaborator set the module needs, with spies on the
 * integration points the tests assert against.
 *
 * @returns Mock dependencies for `init()`.
 */
function createDeps() {
    return {
        database: createMockDatabaseService(),
        serviceRegistry: { register: vi.fn(), get: vi.fn(), watch: vi.fn() } as any,
        menuService: { create: vi.fn(async () => ({})) } as any,
        app: { use: vi.fn() } as any,
        scheduler: null as any
    };
}

describe('AddressTagsModule', () => {
    beforeEach(() => {
        AddressTagService.resetForTests();
    });

    it('exposes correct metadata', () => {
        const module = new AddressTagsModule();
        expect(module.metadata.id).toBe('address-tags');
        expect(module.metadata.name).toBe('Address Tags');
        expect(module.metadata.version).toBe('1.0.0');
    });

    it('init() prepares the service without mounting routes', async () => {
        const module = new AddressTagsModule();
        const deps = createDeps();
        await module.init(deps);
        expect(deps.app.use).not.toHaveBeenCalled();
        expect(deps.serviceRegistry.register).not.toHaveBeenCalled();
        expect(module.getAddressTagService()).toBeInstanceOf(AddressTagService);
    });

    it('run() before init() throws', async () => {
        const module = new AddressTagsModule();
        await expect(module.run()).rejects.toThrow();
    });

    it('init() logs an error naming the backfill migration while unstamped documents exist', async () => {
        // Backstop for the two-deploy provenance rollout: if the liveness
        // filter ships before the 001 migration runs, every tag vanishes from
        // every surface. The named-migration error line is what makes that
        // state diagnosable instead of looking like an empty collection.
        const module = new AddressTagsModule();
        const deps = createDeps();
        deps.database.getCollectionData('module_address-tags_tags').push({
            address: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
            tag: 'legacy',
            createdAt: new Date(),
            updatedAt: new Date()
        });
        const errorSpy = vi.spyOn((module as any).logger, 'error');
        await module.init(deps);
        expect(errorSpy).toHaveBeenCalledWith(
            expect.objectContaining({ unstamped: 1, migration: 'module:address-tags:001_add_provenance_fields' }),
            expect.stringContaining('001_add_provenance_fields')
        );
    });

    it('init() stays quiet when every document carries provenance', async () => {
        const module = new AddressTagsModule();
        const deps = createDeps();
        const errorSpy = vi.spyOn((module as any).logger, 'error');
        await module.init(deps);
        expect(errorSpy).not.toHaveBeenCalled();
    });

    it('run() publishes the service, mounts both routers, and registers the menu item', async () => {
        const module = new AddressTagsModule();
        const deps = createDeps();
        await module.init(deps);
        await module.run();

        expect(deps.serviceRegistry.register).toHaveBeenCalledWith('address-tags', module.getAddressTagService());
        const mounts = deps.app.use.mock.calls.map((call: unknown[]) => call[0]);
        expect(mounts).toContain('/api/address-tags');
        expect(mounts).toContain('/api/admin/system/address-tags');
        expect(deps.menuService.create).toHaveBeenCalledWith(
            expect.objectContaining({ url: '/system/address-tags', namespace: 'main' })
        );
    });

    it('run() puts requireAdmin in front of every admin route and leaves the reads public', async () => {
        // The mutating routes, including the tag-wide delete, rely on the
        // mount-time guard rather than checking the caller themselves, so the
        // guard has to sit in the middleware chain ahead of the router. A
        // route added to the admin router inherits it; a router mounted
        // without it would be open to any caller. The reads are public on
        // purpose, so an anonymous visitor sees a sanctions or freeze warning
        // before sending funds; a login gate added back would hide it.
        const module = new AddressTagsModule();
        const deps = createDeps();
        await module.init(deps);
        await module.run();

        const mountFor = (path: string): unknown[] =>
            deps.app.use.mock.calls.find((call: unknown[]) => call[0] === path) ?? [];
        const adminMount = mountFor('/api/admin/system/address-tags');
        const userMount = mountFor('/api/address-tags');
        expect(adminMount.indexOf(requireAdmin)).toBeGreaterThan(0);
        expect(adminMount.indexOf(requireAdmin)).toBeLessThan(adminMount.length - 1);
        expect(adminMount).not.toContain(requireLogin);
        expect(userMount).not.toContain(requireLogin);
        expect(userMount).not.toContain(requireAdmin);
    });

    it('run() keeps requireLogin on the reverse lookup and off the per-address reads', async () => {
        // `/by-tag` returns every address carrying a tag with no page size, so
        // a public one would hand an anonymous caller the whole freeze or
        // sanctions list in one request. The per-address reads must stay
        // open, because they are how an anonymous visitor sees a warning.
        const module = new AddressTagsModule();
        const deps = createDeps();
        await module.init(deps);
        await module.run();

        const userMount = deps.app.use.mock.calls.find((call: unknown[]) => call[0] === '/api/address-tags') ?? [];
        const router = userMount[userMount.length - 1] as { stack: Array<{ route?: { path: string; stack: Array<{ handle: unknown }> } }> };
        const handlersFor = (path: string): unknown[] =>
            router.stack.find(layer => layer.route?.path === path)?.route?.stack.map(entry => entry.handle) ?? [];
        expect(handlersFor('/by-tag')).toContain(requireLogin);
        expect(handlersFor('/by-address')).not.toContain(requireLogin);
        expect(handlersFor('/suggest')).not.toContain(requireLogin);
    });

    it('run() registers the submenu tab nodes with per-node admin gating', async () => {
        const module = new AddressTagsModule();
        const deps = createDeps();
        await module.init(deps);
        await module.run();

        const tabCalls = deps.menuService.create.mock.calls
            .map((call: unknown[]) => call[0] as { namespace: string; url: string; requiresAdmin?: boolean })
            .filter((node: { namespace: string }) => node.namespace === 'address-tags');
        // Schedules, Database, and Logs are part of the row, not optional
        // extras: a module owning scheduler jobs or a collection has to surface
        // both on its own admin page, every module with an admin page has to
        // surface its log entries, and dropping any of those nodes would
        // silently send an operator back to /system to find this module's rows
        // by hand.
        //
        // The order is asserted, not just the membership. Settings must stay
        // last, after the six tabs that report what the module is doing, so
        // moving it back between them is a visible failure rather than a silent
        // reshuffle of the row.
        expect(tabCalls.map((node: { url: string }) => node.url)).toEqual([
            '/system/address-tags?tab=tags',
            '/system/address-tags?tab=judgements',
            '/system/address-tags?tab=sources',
            '/system/address-tags?tab=schedules',
            '/system/address-tags?tab=database',
            '/system/address-tags?tab=logs',
            '/system/address-tags?tab=settings'
        ]);
        // Outside the System container the non-bypassable admin force does not
        // reach these nodes, so each must carry its own gate.
        expect(tabCalls.every((node: { requiresAdmin?: boolean }) => node.requiresAdmin === true)).toBe(true);
    });

    it('run() registers both curation types once the curation service appears', async () => {
        // The propose tools hold proposals under these type ids. If a type
        // were never registered, every held proposal would sit in the queue
        // with no way to render or decide it.
        const module = new AddressTagsModule();
        const deps = createDeps();
        await module.init(deps);
        await module.run();

        const curationWatch = deps.serviceRegistry.watch.mock.calls.find((call: unknown[]) => call[0] === 'curation');
        expect(curationWatch).toBeDefined();
        const curation = { registerType: vi.fn() };
        curationWatch[1].onAvailable(curation);
        for (const typeId of ['address-tags:tag-change', 'address-tags:ledger-entry']) {
            expect(curation.registerType).toHaveBeenCalledWith(expect.objectContaining({ typeId }), 'address-tags');
        }
    });

    it('run() registers the judgement tools alongside the tag tools when the AI tool registry appears', async () => {
        const module = new AddressTagsModule();
        const deps = createDeps();
        await module.init(deps);
        await module.run();

        const toolsWatch = deps.serviceRegistry.watch.mock.calls.find((call: unknown[]) => call[0] === 'ai-tools');
        const registry = { registerTool: vi.fn(), unregisterTool: vi.fn() };
        toolsWatch[1].onAvailable(registry);
        const names = registry.registerTool.mock.calls.map((call: unknown[]) => (call[0] as { name: string }).name);
        expect(names).toEqual(expect.arrayContaining([
            'address-tags-get-ledger',
            'address-tags-propose-ledger',
            'address-tags-propose-change'
        ]));
    });

    it('run() mounts the judgement routes on the admin router only', async () => {
        // The ledger is admin-only. A judgement route on the public router
        // would hand it to any visitor.
        const module = new AddressTagsModule();
        const deps = createDeps();
        await module.init(deps);
        await module.run();

        const routerAt = (path: string) => {
            const mount = deps.app.use.mock.calls.find((call: unknown[]) => call[0] === path) ?? [];
            return mount[mount.length - 1] as { stack: Array<{ route?: { path: string; methods: Record<string, boolean> } }> };
        };
        const judgementRoutes = (path: string) => routerAt(path).stack
            .filter((layer) => layer.route?.path === '/judgements')
            .flatMap((layer) => Object.keys(layer.route?.methods ?? {}));
        expect(judgementRoutes('/api/admin/system/address-tags').sort()).toEqual(['get', 'post']);
        expect(judgementRoutes('/api/address-tags')).toEqual([]);
    });

    it('run() registers the four ingestion jobs and the expiry sweep when a scheduler is present, none otherwise', async () => {
        const withScheduler = createDeps();
        withScheduler.scheduler = { register: vi.fn(), disable: vi.fn(), unregister: vi.fn() };
        const module = new AddressTagsModule();
        await module.init(withScheduler);
        await module.run();
        const names = withScheduler.scheduler.register.mock.calls.map((call: unknown[]) => call[0]);
        expect(names).toEqual([
            'address-tags:sync-ofac',
            'address-tags:sync-usdt-blacklist',
            'address-tags:verify-frozen',
            'address-tags:sync-stablecoin-scanner',
            'address-tags:expire'
        ]);
        // The Schedules tab picks this module's jobs out of the deployment-wide
        // list by name prefix, and the frontend keeps its own copy of that
        // literal because it cannot import backend code. A job registered
        // without the prefix would simply not appear on the tab, with no error
        // anywhere, so assert the shared assumption here.
        expect(names.every((name: string) => name.startsWith('address-tags:'))).toBe(true);

        AddressTagService.resetForTests();
        const without = createDeps();
        const bare = new AddressTagsModule();
        await bare.init(without);
        // A null scheduler (tests, ENABLE_SCHEDULER=false) must not throw and
        // must register nothing — that absence is the ingestion kill switch.
        await expect(bare.run()).resolves.not.toThrow();
    });
});
