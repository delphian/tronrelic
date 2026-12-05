/**
 * Plugin registry contract tests.
 *
 * Locks in the failure-isolation guarantee that a single malformed plugin
 * module cannot take down SSR for every route. These tests assert the registry
 * skips bad entries with a logged error instead of throwing.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { IPlugin } from '@/types';
import { pluginRegistry } from '../pluginRegistry';

function makePlugin(id: string, overrides: Partial<IPlugin> = {}): IPlugin {
    return {
        manifest: {
            id,
            title: `Plugin ${id}`,
            version: '1.0.0',
            description: 'test plugin'
        },
        ...overrides
    } as IPlugin;
}

describe('pluginRegistry.bootstrap failure isolation', () => {
    let errorSpy: ReturnType<typeof vi.fn<typeof console.error>>;

    beforeEach(() => {
        pluginRegistry.clear();
        errorSpy = vi.fn<typeof console.error>();
        vi.spyOn(console, 'error').mockImplementation(errorSpy);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        pluginRegistry.clear();
    });

    it('registers a well-formed plugin', () => {
        const plugin = makePlugin('good', {
            menuItems: [{ label: 'Good', href: '/good', order: 10 }]
        });
        pluginRegistry.bootstrap([plugin]);
        expect(pluginRegistry.getAllPlugins()).toHaveLength(1);
        expect(pluginRegistry.getMenuItems()).toHaveLength(1);
    });

    it('skips a plugin with no manifest and continues with the rest', () => {
        const good = makePlugin('good');
        const broken = { menuItems: [{ label: 'oops', href: '/x' }] } as unknown as IPlugin;
        pluginRegistry.bootstrap([good, broken]);
        expect(pluginRegistry.getAllPlugins().map(p => p.manifest.id)).toEqual(['good']);
        expect(errorSpy).toHaveBeenCalled();
    });

    it('skips undefined entries instead of throwing on .menuItems access', () => {
        const good = makePlugin('good');
        // Simulates the exact regression: a generated registry that
        // produced `undefined` at one index. The bug used to crash here.
        const plugins = [good, undefined as unknown as IPlugin];
        expect(() => pluginRegistry.bootstrap(plugins)).not.toThrow();
        expect(pluginRegistry.getAllPlugins()).toHaveLength(1);
        expect(errorSpy).toHaveBeenCalled();
    });

    it('skips a plugin whose manifest id is empty', () => {
        const broken = makePlugin('');
        const good = makePlugin('good');
        pluginRegistry.bootstrap([broken, good]);
        expect(pluginRegistry.getAllPlugins().map(p => p.manifest.id)).toEqual(['good']);
        expect(errorSpy).toHaveBeenCalled();
    });

    it('isolates a plugin whose menuItems iterator throws', () => {
        const good = makePlugin('good');
        const throwy = makePlugin('throwy');
        Object.defineProperty(throwy, 'menuItems', {
            get() {
                throw new Error('exploded');
            }
        });
        expect(() => pluginRegistry.bootstrap([good, throwy])).not.toThrow();
        // The good plugin still registers; the throwy one is dropped.
        expect(pluginRegistry.getAllPlugins().map(p => p.manifest.id)).toEqual(['good']);
        expect(errorSpy).toHaveBeenCalled();
    });
});

/**
 * The server resolves a request from `pages.ts` and names the plugin and the
 * registered path to the browser. These tests guard against the browser
 * matching the URL again: a page declared without a component would then
 * fall through to a wildcard page, which draws data fetched for another page.
 */
describe('pluginRegistry.getPageByPluginAndPath', () => {
    /** Stands in for a page component; the lookup never renders it. */
    const Component = () => null;

    afterEach(() => {
        pluginRegistry.clear();
    });

    it('finds the page the plugin registered at that exact path', () => {
        pluginRegistry.bootstrap([makePlugin('blog', {
            pages: [{ path: '/blog/*', component: Component }],
            adminPages: [{ path: '/system/blog', component: Component }]
        })]);
        expect(pluginRegistry.getPageByPluginAndPath('blog', '/blog/*')?.path).toBe('/blog/*');
        expect(pluginRegistry.getPageByPluginAndPath('blog', '/system/blog')?.pluginId).toBe('blog');
    });

    it('does not fall back to a wildcard when the exact page has no component', () => {
        // '/blog/archive' is declared in pages.ts but frontend.ts attaches no
        // component to it, so only the wildcard is in the browser registry.
        pluginRegistry.bootstrap([makePlugin('blog', {
            pages: [{ path: '/blog/*', component: Component }]
        })]);
        expect(pluginRegistry.getPageByPluginAndPath('blog', '/blog/archive')).toBeUndefined();
    });

    it("does not return another plugin's page at the same path", () => {
        pluginRegistry.bootstrap([makePlugin('first', {
            pages: [{ path: '/shared', component: Component }]
        })]);
        expect(pluginRegistry.getPageByPluginAndPath('second', '/shared')).toBeUndefined();
    });
});
