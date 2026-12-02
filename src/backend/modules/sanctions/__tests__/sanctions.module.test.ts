/**
 * @fileoverview Lifecycle tests for the sanctions module: metadata, the
 * init/run split, registry publication, and the admin gate on its router.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createMockDatabaseService } from '../../../tests/vitest/mocks/database-service.js';
import { SanctionsModule, SANCTIONS_SERVICE_NAME } from '../index.js';
import { SanctionsService } from '../services/sanctions.service.js';
import { requireAdmin } from '../../../api/middleware/admin-auth.js';

/**
 * Build the collaborators the module needs, with spies on the integration
 * points the tests assert against.
 *
 * @returns Mock dependencies for `init()`.
 */
function createDeps() {
    return {
        database: createMockDatabaseService(),
        serviceRegistry: { register: vi.fn(), get: vi.fn(), watch: vi.fn() } as any,
        menuService: { create: vi.fn(async () => ({})) } as any,
        app: { use: vi.fn() } as any,
        redis: null,
        sourceHashSalt: 'test-salt'
    };
}

describe('SanctionsModule', () => {
    beforeEach(() => {
        SanctionsService.resetForTests();
    });

    it('exposes correct metadata', () => {
        const module = new SanctionsModule();
        expect(module.metadata.id).toBe('sanctions');
        expect(module.metadata.name).toBe('Sanctions');
        expect(module.metadata.version).toBe('1.0.0');
    });

    it('init() builds the service and index without mounting routes or publishing', async () => {
        const module = new SanctionsModule();
        const deps = createDeps();
        const createIndex = vi.spyOn(deps.database, 'createIndex');
        await module.init(deps);
        expect(deps.app.use).not.toHaveBeenCalled();
        expect(deps.serviceRegistry.register).not.toHaveBeenCalled();
        expect(createIndex).toHaveBeenCalledWith('module_sanctions_settings', { key: 1 }, { unique: true });
        expect(module.getSanctionsService()).toBeInstanceOf(SanctionsService);
    });

    it('run() before init() throws', async () => {
        const module = new SanctionsModule();
        await expect(module.run()).rejects.toThrow('before init');
    });

    it('getSanctionsService() before init() throws', () => {
        const module = new SanctionsModule();
        expect(() => module.getSanctionsService()).toThrow('before init');
    });

    it('run() publishes the service, mounts the gated admin router, and registers the page and its tabs', async () => {
        const module = new SanctionsModule();
        const deps = createDeps();
        await module.init(deps);
        await module.run();

        expect(deps.serviceRegistry.register).toHaveBeenCalledWith(SANCTIONS_SERVICE_NAME, module.getSanctionsService());
        const adminMount: unknown[] = deps.app.use.mock.calls.find((call: unknown[]) => call[0] === '/api/admin/system/sanctions') ?? [];
        // requireAdmin sits between the path and the router, because the
        // handlers trust the mount-time check.
        expect(adminMount.indexOf(requireAdmin)).toBeGreaterThan(0);
        expect(adminMount.indexOf(requireAdmin)).toBeLessThan(adminMount.length - 1);

        expect(deps.menuService.create).toHaveBeenCalledWith(
            expect.objectContaining({ url: '/system/sanctions', namespace: 'main' })
        );
        const tabs = deps.menuService.create.mock.calls
            .map((call: unknown[]) => call[0] as { namespace: string; url: string; requiresAdmin?: boolean })
            .filter((node: { namespace: string }) => node.namespace === 'sanctions');
        expect(tabs.map((node: { url: string }) => node.url)).toEqual([
            '/system/sanctions?tab=settings',
            '/system/sanctions?tab=database',
            '/system/sanctions?tab=logs'
        ]);
        expect(tabs.every((node: { requiresAdmin?: boolean }) => node.requiresAdmin === true)).toBe(true);
    });

    // Bootstrap mounts the middleware before init(), so it must pass requests
    // on untouched until run(), and must never hold a request up after it.
    it('requestMonitor() passes requests straight on before run(), and checks them after', async () => {
        const module = new SanctionsModule();
        const middleware = module.requestMonitor();
        const request = { headers: { 'cf-ipcountry': 'IR' }, ip: '203.0.113.5', method: 'GET', originalUrl: '/api/x?token=1' } as any;
        const next = vi.fn();

        middleware(request, {} as any, next);
        expect(next).toHaveBeenCalledTimes(1);

        await module.init(createDeps());
        const resolve = vi.spyOn(module.getSanctionsService(), 'resolveRequest');
        middleware(request, {} as any, next);
        expect(resolve).not.toHaveBeenCalled();

        await module.run();
        middleware(request, {} as any, next);
        expect(next).toHaveBeenCalledTimes(3);
        expect(resolve).toHaveBeenCalledWith(expect.objectContaining({ path: '/api/x', ip: '203.0.113.5' }));
    });
});
