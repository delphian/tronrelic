/// <reference types="vitest" />

/**
 * @fileoverview Tests for the core widget catalog — the footer zone and
 * the `core:raw-html` widget type that ship out of the box.
 *
 * Guards the contract `WidgetsModule.run()` depends on: the footer zone
 * descriptor exists and the raw-html type registers as `'core'`-owned,
 * carries its config schema into the admin snapshot, and resolves its
 * SSR payload straight from the placement's `instanceConfig`. Mirrors
 * the wiring in `widgets.service.test.ts` so the registration path is
 * exercised for real rather than stubbed.
 *
 * @module backend/modules/widgets/__tests__/core-catalog.test
 */

import { describe, it, expect, vi } from 'vitest';
import Ajv from 'ajv';
import type { ISystemConfig, ISystemConfigService, ISystemLogService } from '@/types';
import { createMockDatabaseService } from '../../../tests/vitest/mocks/database-service.js';
import { createMockServiceRegistry } from '../../../tests/vitest/mocks/service-registry.js';
import { WidgetsService } from '../widgets.service.js';
import { ZoneRegistry } from '../zones/zone-registry.js';
import { WidgetTypeRegistry } from '../widget-types/widget-type-registry.js';
import { PlacementService } from '../placements/placement.service.js';
import { PlacementResolver, type IPreparedRoute } from '../placements/placement-resolver.js';
import { WidgetRouteCache } from '../placements/WidgetRouteCache.js';
import { EmbedResolver } from '../embeds/embed-resolver.js';
import { InstanceConfigValidator } from '../widget-types/instance-config-validator.js';
import { ZoneLayoutService } from '../zones/zone-layout.service.js';
import { __resetKnownZonesForTests } from '../zones/define-zone.js';
import { __resetKnownWidgetTypesForTests } from '../widget-types/define-widget-type.js';
import { CORE_ZONE_DESCRIPTORS } from '../zones/descriptors.js';
import {
    AUTH_BUTTON_TYPE_ID,
    buildCoreWidgetTypeDescriptors,
    LANGUAGE_SWITCHER_TYPE_ID,
    MENU_TYPE_ID,
    RAW_HTML_CONFIG_SCHEMA,
    RAW_HTML_TYPE_ID,
    SITE_LOGO_TYPE_ID,
    TAB_BAR_TYPE_ID
} from '../widget-types/core-widget-types.js';

/**
 * Core widget-type descriptors built over a mock service registry. The
 * block-ticker fetcher resolves `'blockchain'` from the registry at fetch
 * time; an empty mock registry returns undefined, which the fetcher
 * handles by yielding `{ block: null }`. The raw-html assertions below
 * never exercise the ticker, so the empty registry is sufficient.
 */
const coreWidgetTypeDescriptors = buildCoreWidgetTypeDescriptors({
    serviceRegistry: createMockServiceRegistry(),
    systemConfig: buildSystemConfig(async () => ({ authButtonImageUrl: '/uploads/sign-in.png' }))
});

/**
 * Build a system-config stub whose `getConfig` answers with the given
 * function. Only `getConfig` is read by the catalog, through the
 * auth-button fetcher, so nothing else is implemented.
 */
function buildSystemConfig(getConfig: () => Promise<Partial<ISystemConfig>>): ISystemConfigService {
    return { getConfig } as unknown as ISystemConfigService;
}

/**
 * Minimal `ISystemLogService` stub — every method is a spy/no-op so the
 * registration path can log freely without a backing store.
 */
class MockLogger implements ISystemLogService {
    public level = 'info';
    public fatal = vi.fn();
    public error = vi.fn();
    public warn = vi.fn();
    public info = vi.fn();
    public debug = vi.fn();
    public trace = vi.fn();
    public child = vi.fn((_b: Record<string, unknown>): ISystemLogService => this);
    public async initialize() {}
    public async saveLog() {}
    public async getLogs() {
        return { logs: [], total: 0, page: 1, limit: 50, totalPages: 0, hasNextPage: false, hasPrevPage: false };
    }
    public async markAsResolved() {}
    public async cleanup() { return 0; }
    public async getStatistics() { return { total: 0, byLevel: {} as any, byService: {}, unresolved: 0 }; }
    public async getLogById() { return null; }
    public async markAsUnresolved() { return null; }
    public async deleteAllLogs() { return 0; }
    public async getStats() { return { total: 0, byLevel: {} as any, resolved: 0, unresolved: 0 }; }
    public async waitUntilInitialized() {}
}

/**
 * Build a fully wired WidgetsService over fresh collaborators, mirroring
 * `WidgetsModule.init()`.
 *
 * Each call stands for a fresh process, so it also clears the
 * process-wide sets of minted zone and widget-type ids. Without that, a
 * test that builds the service twice would register `site-top` a second
 * time and trip the duplicate-id guard in `defineZone`.
 *
 * @returns The wired service, ready for zones and types to be registered.
 */
function buildWidgetsService(): { widgets: WidgetsService } {
    __resetKnownZonesForTests();
    __resetKnownWidgetTypesForTests();
    const logger = new MockLogger();
    const db = createMockDatabaseService();
    PlacementService.__resetForTests();
    PlacementService.setDependencies(db, logger);
    const placements = PlacementService.getInstance();
    const zones = new ZoneRegistry(logger);
    const types = new WidgetTypeRegistry(logger);
    const resolver = new PlacementResolver(placements, types, logger);
    ZoneLayoutService.__resetForTests();
    ZoneLayoutService.setDependencies(db, logger);
    const zoneLayouts = ZoneLayoutService.getInstance();
    WidgetsService.__resetForTests();
    const embeds = new EmbedResolver(types, new InstanceConfigValidator(logger), logger);
    WidgetsService.setDependencies(zones, types, placements, resolver, new WidgetRouteCache<IPreparedRoute>(), zoneLayouts, embeds, logger);
    return { widgets: WidgetsService.getInstance() };
}

describe('Core zone catalog', () => {
    it('declares a site-host footer zone', () => {
        const footer = CORE_ZONE_DESCRIPTORS.find(z => z.id === 'footer');
        expect(footer).toBeDefined();
        expect(footer?.host).toBe('site');
    });

    it('registers the footer zone through the public service', () => {
        const { widgets } = buildWidgetsService();
        for (const descriptor of CORE_ZONE_DESCRIPTORS) {
            widgets.registerZone(descriptor, 'core');
        }
        expect(widgets.hasZone('footer')).toBe(true);
    });

    it('declares a site-host site-top zone above the header zone', () => {
        // The zone only does its job if it sorts ahead of 'ticker-after',
        // because the editor track is what tells an operator which zone is
        // the top of the page. `order: 0` is also the case a truthiness
        // check on the field would silently drop.
        const siteTop = CORE_ZONE_DESCRIPTORS.find(z => z.id === 'site-top');
        expect(siteTop).toBeDefined();
        expect(siteTop?.host).toBe('site');
        expect(siteTop?.order).toBe(0);
    });

    it('orders site-track zones by descriptor order, not alphabetically', () => {
        // Regression guard: the site track must read page top-to-bottom —
        // site-top, then the header zone, then the footer. The previous
        // alphabetical snapshot sort put 'footer' ahead of 'ticker-after'.
        const { widgets } = buildWidgetsService();
        for (const descriptor of CORE_ZONE_DESCRIPTORS) {
            widgets.registerZone(descriptor, 'core');
        }
        const siteTrack = widgets.listZones().tracks.find(track => track.id === 'site');
        expect(siteTrack?.zones.map(zone => zone.id)).toEqual(['site-top', 'ticker-after', 'footer', 'mobile-tab-bar']);
    });

    it('declares a site-host mobile tab bar zone after the footer', () => {
        // The root layout renders this zone fixed to the bottom of the
        // screen; listing it last in the site track matches where it sits.
        const tabBar = CORE_ZONE_DESCRIPTORS.find(z => z.id === 'mobile-tab-bar');
        expect(tabBar).toBeDefined();
        expect(tabBar?.host).toBe('site');
        expect(tabBar?.order).toBeGreaterThan(CORE_ZONE_DESCRIPTORS.find(z => z.id === 'footer')!.order!);
    });
});

describe('Core widget-type catalog (raw-html)', () => {
    it('registers as core-owned and exposes its config schema', () => {
        const { widgets } = buildWidgetsService();
        for (const descriptor of coreWidgetTypeDescriptors) {
            widgets.registerType(descriptor, 'core');
        }

        expect(widgets.hasType(RAW_HTML_TYPE_ID)).toBe(true);
        const schema = widgets.getTypeConfigSchema(RAW_HTML_TYPE_ID);
        expect(schema?.required).toContain('content');

        const record = widgets.listTypes().groups
            .flatMap(g => g.types)
            .find(t => t.id === RAW_HTML_TYPE_ID);
        expect(record?.pluginId).toBe('core');
    });

    it('resolves SSR payload from the placement instance config', async () => {
        const { widgets } = buildWidgetsService();
        widgets.registerZone(
            CORE_ZONE_DESCRIPTORS.find(z => z.id === 'footer')!,
            'core'
        );
        for (const descriptor of coreWidgetTypeDescriptors) {
            widgets.registerType(descriptor, 'core');
        }

        await widgets.createPlacement({
            typeId: RAW_HTML_TYPE_ID,
            zoneId: 'footer',
            routes: [],
            instanceConfig: { content: '<p>hi</p>', mode: 'html' }
        });

        const resolved = await widgets.fetchWidgetsForRoute('/');
        const widget = resolved.find(w => w.id === RAW_HTML_TYPE_ID);
        expect(widget?.zone).toBe('footer');
        expect(widget?.data).toEqual({ content: '<p>hi</p>', mode: 'html', translationKey: null });
    });

    /**
     * Resolve the raw-html SSR payload for one placement config, through a
     * real placement in the `footer` zone.
     *
     * @param instanceConfig - The placement settings under test.
     * @returns The widget data the resolver produced.
     */
    async function resolveRawHtml(instanceConfig: Record<string, unknown>): Promise<unknown> {
        const { widgets } = buildWidgetsService();
        widgets.registerZone(CORE_ZONE_DESCRIPTORS.find(z => z.id === 'footer')!, 'core');
        for (const descriptor of coreWidgetTypeDescriptors) {
            widgets.registerType(descriptor, 'core');
        }
        await widgets.createPlacement({ typeId: RAW_HTML_TYPE_ID, zoneId: 'footer', routes: [], instanceConfig });
        const resolved = await widgets.fetchWidgetsForRoute('/');
        return resolved.find(w => w.id === RAW_HTML_TYPE_ID)?.data;
    }

    it('carries a usable translation key, trimmed', async () => {
        await expect(resolveRawHtml({ content: '<p>hi</p>', translationKey: ' footer.legal ' }))
            .resolves.toEqual({ content: '<p>hi</p>', mode: 'html', translationKey: 'footer.legal' });
    });

    it('drops a translation key the localization module would refuse', async () => {
        // A row edited by hand never went through the schema. A key with a
        // space would be dropped by the localization module without an
        // error, so the block renders untranslated instead.
        await expect(resolveRawHtml({ content: '<p>hi</p>', translationKey: 'footer legal' }))
            .resolves.toEqual({ content: '<p>hi</p>', mode: 'html', translationKey: null });
        await expect(resolveRawHtml({ content: '<p>hi</p>', translationKey: '' }))
            .resolves.toEqual({ content: '<p>hi</p>', mode: 'html', translationKey: null });
    });

    describe('config schema', () => {
        const ajv = new Ajv({ allErrors: true, strict: false });
        const validate = ajv.compile(RAW_HTML_CONFIG_SCHEMA);
        const longContent = 'x'.repeat(4001);

        it('limits content to 4,000 characters only when a translation key is set', () => {
            // The localization module drops English text over 4,000
            // characters, so a longer translated block would never reach
            // the Translations tab.
            expect(validate({ content: longContent, translationKey: 'footer.legal' })).toBe(false);
            expect(validate({ content: 'x'.repeat(4000), translationKey: 'footer.legal' })).toBe(true);
            expect(validate({ content: longContent })).toBe(true);
            expect(validate({ content: longContent, translationKey: '' })).toBe(true);
        });

        it('refuses a translation key with characters a key cannot hold', () => {
            expect(validate({ content: '<p>hi</p>', translationKey: 'footer legal' })).toBe(false);
            expect(validate({ content: '<p>hi</p>', translationKey: 'footer.legal_2:a-b' })).toBe(true);
        });
    });
});

describe('Core widget-type catalog (auth-button)', () => {
    /**
     * Resolve the auth-button's SSR payload from a catalog built over the
     * given system configuration, through a real placement in the
     * `site-top` zone.
     *
     * @param getConfig - What the system configuration answers.
     * @returns The widget data the resolver produced, or undefined when the
     *          widget was dropped.
     */
    async function resolveAuthButton(
        getConfig: () => Promise<Partial<ISystemConfig>>,
        instanceConfig?: Record<string, unknown>
    ): Promise<unknown> {
        const { widgets } = buildWidgetsService();
        widgets.registerZone(CORE_ZONE_DESCRIPTORS.find(z => z.id === 'site-top')!, 'core');
        const descriptors = buildCoreWidgetTypeDescriptors({
            serviceRegistry: createMockServiceRegistry(),
            systemConfig: buildSystemConfig(getConfig)
        });
        for (const descriptor of descriptors) {
            widgets.registerType(descriptor, 'core');
        }
        await widgets.createPlacement({
            typeId: AUTH_BUTTON_TYPE_ID,
            zoneId: 'site-top',
            routes: [],
            ...(instanceConfig ? { instanceConfig } : {})
        });
        const resolved = await widgets.fetchWidgetsForRoute('/');
        return resolved.find(w => w.id === AUTH_BUTTON_TYPE_ID)?.data;
    }

    /** Tray settings a placement with no configuration resolves to. */
    const DEFAULT_TRAY = { links: [], direction: 'right', opacity: 85 };

    it('carries the administrator\'s sign-in image', async () => {
        await expect(resolveAuthButton(async () => ({ authButtonImageUrl: '/uploads/sign-in.png' })))
            .resolves.toEqual({ imageUrl: '/uploads/sign-in.png', ...DEFAULT_TRAY });
    });

    it('falls back to the text button when no image is set', async () => {
        await expect(resolveAuthButton(async () => ({ authButtonImageUrl: null })))
            .resolves.toEqual({ imageUrl: null, ...DEFAULT_TRAY });
        await expect(resolveAuthButton(async () => ({})))
            .resolves.toEqual({ imageUrl: null, ...DEFAULT_TRAY });
    });

    it('still renders when the configuration cannot be read (auth-button)', async () => {
        // A missing widget would leave the site with no way to sign in, so a
        // failed read degrades to the text button instead of dropping it.
        await expect(resolveAuthButton(async () => { throw new Error('database down'); }))
            .resolves.toEqual({ imageUrl: null, ...DEFAULT_TRAY });
    });

    it('carries the placement\'s tray direction, opacity, and links', async () => {
        const data = await resolveAuthButton(async () => ({}), {
            direction: 'down',
            opacity: 60,
            links: [
                { icon: 'Wallet', label: ' Wallets ', url: '/profile/wallets', audience: 'signed-in' },
                { icon: 'BookOpen', label: 'Docs', url: 'https://example.com/docs' }
            ]
        });
        expect(data).toEqual({
            imageUrl: null,
            direction: 'down',
            opacity: 60,
            links: [
                { icon: 'Wallet', label: 'Wallets', url: '/profile/wallets', audience: 'signed-in' },
                { icon: 'BookOpen', label: 'Docs', url: 'https://example.com/docs', audience: 'everyone' }
            ]
        });
    });

    it('drops tray links that could not render safely', async () => {
        // createPlacement does not run the schema (the controller does), so
        // this row reaches the fetcher exactly as a hand-edited document would.
        // A script URL, a protocol-relative URL (with a slash or with the
        // backslash browsers treat as one), an impossible icon name, and
        // an empty label each cost that one link and nothing else.
        const data = await resolveAuthButton(async () => ({}), {
            links: [
                { icon: 'Wallet', label: 'Script', url: 'javascript:alert(1)' },
                { icon: 'Wallet', label: 'Elsewhere', url: '//evil.example' },
                { icon: 'Wallet', label: 'Backslash', url: '/\\evil.example' },
                { icon: 'not an icon', label: 'Bad icon', url: '/a' },
                { icon: 'Wallet', label: '   ', url: '/b' },
                'not an object',
                { icon: 'House', label: 'Home', url: '/' }
            ]
        });
        expect((data as { links: unknown[] }).links).toEqual([
            { icon: 'House', label: 'Home', url: '/', audience: 'everyone' }
        ]);
    });
});

describe('Core widget-type catalog (site-logo, menu)', () => {
    /**
     * Resolve one core widget's SSR payload through a real placement in the
     * `site-top` zone.
     *
     * @param typeId - The core widget type to place.
     * @param instanceConfig - The placement's operator config, if any.
     * @returns The widget data the resolver produced.
     */
    async function resolveCoreWidget(typeId: string, instanceConfig?: Record<string, unknown>): Promise<unknown> {
        const { widgets } = buildWidgetsService();
        widgets.registerZone(CORE_ZONE_DESCRIPTORS.find(z => z.id === 'site-top')!, 'core');
        for (const descriptor of coreWidgetTypeDescriptors) {
            widgets.registerType(descriptor, 'core');
        }
        await widgets.createPlacement({ typeId, zoneId: 'site-top', routes: [], ...(instanceConfig ? { instanceConfig } : {}) });
        const resolved = await widgets.fetchWidgetsForRoute('/');
        return resolved.find(w => w.id === typeId)?.data;
    }

    it('shows the default wordmark until an operator sets one', async () => {
        await expect(resolveCoreWidget(SITE_LOGO_TYPE_ID)).resolves.toEqual({ text: 'TronRelic', imageUrl: null });
        await expect(resolveCoreWidget(SITE_LOGO_TYPE_ID, { text: '   ' })).resolves.toEqual({ text: 'TronRelic', imageUrl: null });
        await expect(resolveCoreWidget(SITE_LOGO_TYPE_ID, { text: ' Relic ' })).resolves.toEqual({ text: 'Relic', imageUrl: null });
    });

    it('carries the logo image when the placement sets an on-site or http(s) URL', async () => {
        await expect(resolveCoreWidget(SITE_LOGO_TYPE_ID, { imageUrl: ' /uploads/logo.png ' }))
            .resolves.toEqual({ text: 'TronRelic', imageUrl: '/uploads/logo.png' });
        await expect(resolveCoreWidget(SITE_LOGO_TYPE_ID, { imageUrl: 'https://cdn.example.com/logo.svg' }))
            .resolves.toEqual({ text: 'TronRelic', imageUrl: 'https://cdn.example.com/logo.svg' });
    });

    it('drops a stored logo image that could load from another host or run script', async () => {
        // The API refuses these on write; the fetcher refuses them again
        // because a row edited by hand never went through the API.
        for (const imageUrl of ['//evil.example/logo.png', '/\\evil.example/logo.png', 'javascript:alert(1)', 'data:image/png;base64,AAAA', '/uploads/a b.png', '']) {
            await expect(resolveCoreWidget(SITE_LOGO_TYPE_ID, { imageUrl }))
                .resolves.toEqual({ text: 'TronRelic', imageUrl: null });
        }
    });

    it('carries only the menu namespace and alignment, never the per-visitor menu items', async () => {
        // The items differ by visitor and this payload is cached per route,
        // so they must reach the component another way.
        await expect(resolveCoreWidget(MENU_TYPE_ID)).resolves.toEqual({ namespace: 'main', align: 'flex-end' });
        await expect(resolveCoreWidget(MENU_TYPE_ID, { namespace: 'footer', align: 'center' }))
            .resolves.toEqual({ namespace: 'footer', align: 'center' });
    });

    it('falls back to the main namespace when a stored namespace is malformed', async () => {
        // The API refuses these on write; the fetcher refuses them again
        // because the root layout puts the value in a menu API URL.
        for (const namespace of ['Main', 'a b', '../admin', '', 'x'.repeat(65)]) {
            await expect(resolveCoreWidget(MENU_TYPE_ID, { namespace }))
                .resolves.toEqual({ namespace: 'main', align: 'flex-end' });
        }
    });

    it('carries only the language switcher label styles, never the language list', async () => {
        // The languages depend on the page and change on client-side
        // navigation, so the component works them out itself.
        await expect(resolveCoreWidget(LANGUAGE_SWITCHER_TYPE_ID))
            .resolves.toEqual({ display: 'native', mobileDisplay: 'flags' });
        await expect(resolveCoreWidget(LANGUAGE_SWITCHER_TYPE_ID, { display: 'code', mobileDisplay: 'labels' }))
            .resolves.toEqual({ display: 'code', mobileDisplay: 'labels' });
        await expect(resolveCoreWidget(LANGUAGE_SWITCHER_TYPE_ID, { mobileDisplay: 'icons' }))
            .resolves.toEqual({ display: 'native', mobileDisplay: 'flags' });
    });

    it('carries only the tab bar namespaces and settings, with defaults when none are set', async () => {
        // Like the menu widget, the tab items are per visitor and must not
        // ride in this route-cached payload.
        await expect(resolveCoreWidget(TAB_BAR_TYPE_ID)).resolves.toEqual({
            namespace: 'main',
            maxTabs: 4,
            menuTab: true,
            panelNamespace: 'main',
            languageSwitcher: true
        });
        await expect(resolveCoreWidget(TAB_BAR_TYPE_ID, {
            namespace: 'mobile',
            maxTabs: 3,
            menuTab: false,
            panelNamespace: 'footer',
            languageSwitcher: false
        })).resolves.toEqual({
            namespace: 'mobile',
            maxTabs: 3,
            menuTab: false,
            panelNamespace: 'footer',
            languageSwitcher: false
        });
    });

    it('replaces a stored tab count or namespace the tab bar cannot use', async () => {
        // The API refuses these on write; the fetcher refuses them again
        // because a row edited by hand never went through the API, and both
        // namespaces end up in a menu API URL.
        for (const maxTabs of [1, 6, 2.5, '3']) {
            await expect(resolveCoreWidget(TAB_BAR_TYPE_ID, { maxTabs }))
                .resolves.toMatchObject({ maxTabs: 4 });
        }
        await expect(resolveCoreWidget(TAB_BAR_TYPE_ID, { namespace: '../admin', panelNamespace: 'a b' }))
            .resolves.toMatchObject({ namespace: 'main', panelNamespace: 'main' });
    });
});
