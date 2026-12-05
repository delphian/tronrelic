/**
 * Server-side plugin page registry tests.
 *
 * The registry must resolve a page from the component-free page declarations
 * and never import the frontend registry, because Next.js would then send
 * every plugin's page components to every visitor. These tests lock that in,
 * along with the lookup rules the catch-all routes depend on: enabled plugins
 * only, wildcards, and first-wins collisions shared with the client registry.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { IPluginPages } from '@/types';

const state = vi.hoisted(() => ({
    pluginPages: [] as IPluginPages[],
    enabledIds: [] as string[]
}));

vi.mock('../../components/plugins/pluginPages.generated', () => ({
    get pluginPages() {
        return state.pluginPages;
    },
    failedPluginPageLoads: []
}));

vi.mock('../../components/plugins/plugins.generated', () => {
    throw new Error('serverPluginRegistry imported plugins.generated, which carries page components');
});

vi.mock('../api-url', () => ({
    getServerSideApiUrlWithPath: () => 'http://backend.test/api'
}));

vi.mock('react', async (importOriginal) => ({
    ...(await importOriginal<typeof import('react')>()),
    cache: <T>(fn: T): T => fn
}));

/**
 * Builds a plugin's page declarations with a valid manifest, so each test
 * states only the pages it is about.
 *
 * @param id - Plugin id, which the registry attaches to every page it returns.
 * @param overrides - The pages or admin pages the test declares.
 * @returns A page declarations object shaped like a plugin's pages.ts export.
 */
function makePages(id: string, overrides: Partial<IPluginPages> = {}): IPluginPages {
    return {
        manifest: { id, title: `Plugin ${id}`, version: '1.0.0', description: 'test plugin' },
        ...overrides
    } as IPluginPages;
}

/**
 * Loads a fresh copy of the registry, because it builds its path index once
 * per module instance and each test declares different pages.
 *
 * @returns The registry's lookup function.
 */
async function loadRegistry() {
    vi.resetModules();
    const module = await import('../serverPluginRegistry');
    return module.getEnabledPluginPageConfig;
}

describe('serverPluginRegistry.getEnabledPluginPageConfig', () => {
    beforeEach(() => {
        state.pluginPages = [];
        state.enabledIds = [];
        vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
            new Response(JSON.stringify({ manifests: state.enabledIds.map(id => ({ id })) }), { status: 200 })
        );
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('returns the declaration with its plugin id when the plugin is enabled', async () => {
        state.pluginPages = [makePages('alpha', { pages: [{ path: '/alpha', title: 'Alpha' }] })];
        state.enabledIds = ['alpha'];
        const lookup = await loadRegistry();
        expect(await lookup('/alpha')).toEqual({ path: '/alpha', title: 'Alpha', pluginId: 'alpha' });
    });

    it('returns null when the owning plugin is disabled', async () => {
        state.pluginPages = [makePages('alpha', { pages: [{ path: '/alpha' }] })];
        const lookup = await loadRegistry();
        expect(await lookup('/alpha')).toBeNull();
    });

    it('returns null for a path no plugin declares', async () => {
        state.pluginPages = [makePages('alpha', { pages: [{ path: '/alpha' }] })];
        state.enabledIds = ['alpha'];
        const lookup = await loadRegistry();
        expect(await lookup('/beta')).toBeNull();
    });

    it('resolves admin pages and wildcard pages', async () => {
        state.pluginPages = [
            makePages('blog', {
                pages: [{ path: '/blog/*' }],
                adminPages: [{ path: '/system/plugins/blog/posts' }]
            })
        ];
        state.enabledIds = ['blog'];
        const lookup = await loadRegistry();
        expect((await lookup('/blog/my-post'))?.pluginId).toBe('blog');
        expect((await lookup('/system/plugins/blog/posts'))?.pluginId).toBe('blog');
    });

    it('keeps the first plugin to declare a path', async () => {
        state.pluginPages = [
            makePages('first', { pages: [{ path: '/shared' }] }),
            makePages('second', { pages: [{ path: '/shared' }] })
        ];
        state.enabledIds = ['first', 'second'];
        const lookup = await loadRegistry();
        expect((await lookup('/shared'))?.pluginId).toBe('first');
    });

    it('skips a plugin whose page has no path and keeps the others', async () => {
        state.pluginPages = [
            makePages('broken', { pages: [{} as never] }),
            makePages('good', { pages: [{ path: '/good' }] })
        ];
        state.enabledIds = ['broken', 'good'];
        const lookup = await loadRegistry();
        expect((await lookup('/good'))?.pluginId).toBe('good');
        expect(console.error).toHaveBeenCalled();
    });
});
