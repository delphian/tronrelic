/// <reference types="vitest" />

/**
 * @fileoverview Unit tests for the unified WidgetsService.
 *
 * Exercises the public IWidgetsService surface end-to-end with the
 * internal collaborators wired the way WidgetsModule.init() wires them
 * in production. Mongo backing is the shared in-memory mock so the
 * placement service's upsert/find semantics are exercised for real
 * rather than stubbed.
 *
 * @module backend/modules/widgets/__tests__/widgets.service.test
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { ISystemLogService } from '@/types';
import { SITE_ZONE_ROUTE_FILTER_REASON } from '@/types';
import { RouteFilterOnSiteZoneError } from '../widgets.errors.js';
import { createMockDatabaseService } from '../../../tests/vitest/mocks/database-service.js';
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
 * Build a fully wired WidgetsService over fresh internal collaborators
 * and a fresh in-memory database. Mirrors the wiring WidgetsModule.init()
 * performs in production.
 */
function buildWidgetsService(): {
    widgets: WidgetsService;
    zones: ZoneRegistry;
    types: WidgetTypeRegistry;
    placements: PlacementService;
    logger: MockLogger;
} {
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
    return { widgets: WidgetsService.getInstance(), zones, types, placements, logger };
}

beforeEach(() => {
    __resetKnownZonesForTests();
    __resetKnownWidgetTypesForTests();
});

describe('WidgetsService.registerZone', () => {
    it('registers a zone and surfaces it in the snapshot', () => {
        const { widgets } = buildWidgetsService();
        widgets.registerZone({
            id: 'my-plugin:sidebar',
            label: 'Sidebar',
            description: 'Right rail',
            host: 'plugin',
            layout: 'vertical'
        }, 'my-plugin');

        expect(widgets.hasZone('my-plugin:sidebar')).toBe(true);
        const snapshot = widgets.listZones();
        const allZoneIds = snapshot.tracks.flatMap(t => t.zones.map(z => z.id));
        expect(allZoneIds).toContain('my-plugin:sidebar');
    });

    it('rejects empty ownerId', () => {
        const { widgets } = buildWidgetsService();
        expect(() => widgets.registerZone({
            id: 'x:y',
            label: 'X',
            description: 'X',
            host: 'plugin'
        }, '')).toThrow(/requires a non-empty string ownerId/);
    });
});

describe('WidgetsService.registerType', () => {
    it('registers a widget type and surfaces it in the snapshot', () => {
        const { widgets } = buildWidgetsService();
        widgets.registerType({
            id: 'my-plugin:feed',
            label: 'Feed',
            description: 'Feed widget',
            defaultDataFetcher: async () => ({})
        }, 'my-plugin');

        expect(widgets.hasType('my-plugin:feed')).toBe(true);
        const snapshot = widgets.listTypes();
        const allTypeIds = snapshot.groups.flatMap(g => g.types.map(t => t.id));
        expect(allTypeIds).toContain('my-plugin:feed');
    });

    it('carries the declared configSchema into the snapshot for the placement editor', () => {
        const { widgets } = buildWidgetsService();
        const configSchema = {
            type: 'object' as const,
            additionalProperties: false,
            properties: {
                maxPosts: { type: 'integer' as const, minimum: 1, maximum: 20, default: 5 }
            }
        };
        widgets.registerType({
            id: 'my-plugin:configured',
            label: 'Configured',
            description: 'Has a config schema',
            defaultDataFetcher: async () => ({}),
            configSchema
        }, 'my-plugin');

        const record = widgets.listTypes().groups
            .flatMap(g => g.types)
            .find(t => t.id === 'my-plugin:configured');
        expect(record?.configSchema).toEqual(configSchema);
    });

    it('omits configSchema from the snapshot when the type declares none', () => {
        const { widgets } = buildWidgetsService();
        widgets.registerType({
            id: 'my-plugin:plain',
            label: 'Plain',
            description: 'No config schema',
            defaultDataFetcher: async () => ({})
        }, 'my-plugin');

        const record = widgets.listTypes().groups
            .flatMap(g => g.types)
            .find(t => t.id === 'my-plugin:plain');
        expect(record?.configSchema).toBeUndefined();
    });

    it('same-owner re-registration is a no-op (existing descriptor preserved)', () => {
        const { widgets, logger } = buildWidgetsService();
        widgets.registerType({
            id: 'p:t',
            label: 'A',
            description: 'A',
            defaultDataFetcher: async () => ({ first: true })
        }, 'p');
        const secondDisposer = widgets.registerType({
            id: 'p:t',
            label: 'B',
            description: 'B',
            defaultDataFetcher: async () => ({ second: true })
        }, 'p');

        // No-op disposer should not throw on invocation.
        expect(() => secondDisposer()).not.toThrow();
        expect(logger.warn).toHaveBeenCalled();
    });

    it('cross-owner conflict throws', () => {
        const { widgets } = buildWidgetsService();
        widgets.registerType({
            id: 'shared:id',
            label: 'A',
            description: 'A',
            defaultDataFetcher: async () => ({})
        }, 'plugin-a');

        expect(() => widgets.registerType({
            id: 'shared:id',
            label: 'B',
            description: 'B',
            defaultDataFetcher: async () => ({})
        }, 'plugin-b')).toThrow(/is already owned by 'plugin-a'/);
    });
});

describe('WidgetsService.registerWidget', () => {
    it('caches plugin defaults, registers type, and upserts a plugin-source placement', async () => {
        const { widgets } = buildWidgetsService();
        widgets.registerZone({
            id: 'main-after', label: 'Main after', description: 'm', host: 'core'
        }, 'core');

        await widgets.registerWidget({
            id: 'p:feed',
            label: 'Feed',
            description: 'Feed',
            defaultZoneId: 'main-after',
            defaultRoutes: ['/'],
            defaultOrder: 25,
            defaultTitle: 'My Feed',
            defaultDataFetcher: async () => ({})
        }, 'p');

        expect(widgets.hasType('p:feed')).toBe(true);
        const list = await widgets.listPlacements({ pluginId: 'p' });
        expect(list).toHaveLength(1);
        expect(list[0]).toMatchObject({
            typeId: 'p:feed',
            zoneId: 'main-after',
            order: 25,
            title: 'My Feed',
            source: 'plugin',
            pluginId: 'p',
            enabled: true
        });
    });

    it('re-registration preserves operator overrides on existing placement', async () => {
        const { widgets } = buildWidgetsService();
        widgets.registerZone({ id: 'main-after', label: 'm', description: 'm', host: 'core' }, 'core');

        await widgets.registerWidget({
            id: 'p:feed',
            label: 'Feed',
            description: 'Feed',
            defaultZoneId: 'main-after',
            defaultRoutes: ['/'],
            defaultOrder: 25,
            defaultDataFetcher: async () => ({})
        }, 'p');

        const [original] = await widgets.listPlacements({ pluginId: 'p' });
        await widgets.updatePlacement(original.id, { order: 5, routes: ['/operator-set'] });
        await widgets.unregisterAllForOwner('p');

        // Re-register with the same args
        await widgets.registerWidget({
            id: 'p:feed',
            label: 'Feed',
            description: 'Feed',
            defaultZoneId: 'main-after',
            defaultRoutes: ['/'],
            defaultOrder: 25,
            defaultDataFetcher: async () => ({})
        }, 'p');

        const [restored] = await widgets.listPlacements({ pluginId: 'p' });
        expect(restored.enabled).toBe(true);
        expect(restored.order).toBe(5);
        expect(restored.routes).toEqual(['/operator-set']);
    });

    /**
     * Guards the bug where a plugin widget an operator switched off came back
     * on, because each start and each re-enable wrote `enabled: true`.
     */
    it('keeps a placement the operator switched off switched off across a disable/enable cycle', async () => {
        const { widgets } = buildWidgetsService();
        widgets.registerZone({ id: 'main-after', label: 'm', description: 'm', host: 'core' }, 'core');
        const input = {
            id: 'p:feed',
            label: 'Feed',
            description: 'Feed',
            defaultZoneId: 'main-after',
            defaultRoutes: ['/'],
            defaultDataFetcher: async () => ({})
        };

        await widgets.registerWidget(input, 'p');
        const [original] = await widgets.listPlacements({ pluginId: 'p' });
        await widgets.updatePlacement(original.id, { enabled: false });
        await widgets.unregisterAllForOwner('p');
        await widgets.registerWidget(input, 'p');

        const [after] = await widgets.listPlacements({ pluginId: 'p' });
        expect(after.id).toBe(original.id);
        expect(after.enabled).toBe(false);
        expect(await widgets.fetchWidgetsForRoute('/')).toEqual([]);
    });

    it("refuses ownerId 'core'", async () => {
        const { widgets } = buildWidgetsService();
        await expect(widgets.registerWidget({
            id: 'core:x',
            label: 'X',
            description: 'X',
            defaultZoneId: 'main-after',
            defaultRoutes: [],
            defaultDataFetcher: async () => ({})
        }, 'core')).rejects.toThrow(/core does not create plugin-source placements/);
    });

    it('warns when targeting an unknown zone but still upserts the placement', async () => {
        const { widgets, logger } = buildWidgetsService();
        await widgets.registerWidget({
            id: 'p:feed',
            label: 'Feed',
            description: 'Feed',
            defaultZoneId: 'unknown-zone',
            defaultRoutes: [],
            defaultDataFetcher: async () => ({})
        }, 'p');

        expect(logger.warn).toHaveBeenCalled();
        const list = await widgets.listPlacements({ pluginId: 'p' });
        expect(list).toHaveLength(1);
        expect(list[0].zoneId).toBe('unknown-zone');
    });

    it('refuses to upsert a placement for a typeId owned by a different plugin', async () => {
        const { widgets } = buildWidgetsService();
        widgets.registerZone({
            id: 'main-after', label: 'm', description: 'm', host: 'core'
        }, 'core');

        await widgets.registerWidget({
            id: 'shared:feed',
            label: 'Feed A',
            description: 'A',
            defaultZoneId: 'main-after',
            defaultRoutes: ['/'],
            defaultDataFetcher: async () => ({ owner: 'a' })
        }, 'plugin-a');

        await expect(widgets.registerWidget({
            id: 'shared:feed',
            label: 'Feed B',
            description: 'B',
            defaultZoneId: 'main-after',
            defaultRoutes: ['/'],
            defaultDataFetcher: async () => ({ owner: 'b' })
        }, 'plugin-b')).rejects.toThrow(/already owned by plugin "plugin-a"/);

        // Plugin B must not have a placement and must not have poisoned the cache.
        const bPlacements = await widgets.listPlacements({ pluginId: 'plugin-b' });
        expect(bPlacements).toHaveLength(0);

        // Plugin A's placement and type are unchanged.
        const aPlacements = await widgets.listPlacements({ pluginId: 'plugin-a' });
        expect(aPlacements).toHaveLength(1);
        expect(aPlacements[0].typeId).toBe('shared:feed');
    });
});

describe('WidgetsService.unregisterAllForOwner', () => {
    it('disposes types and zones and leaves placement rows untouched', async () => {
        const { widgets } = buildWidgetsService();
        widgets.registerZone({ id: 'core-zone', label: 'c', description: 'c', host: 'core' }, 'core');
        widgets.registerZone({ id: 'p:owned', label: 'p', description: 'p', host: 'plugin' }, 'p');
        await widgets.registerWidget({
            id: 'p:feed',
            label: 'F',
            description: 'F',
            defaultZoneId: 'core-zone',
            defaultRoutes: [],
            defaultDataFetcher: async () => ({})
        }, 'p');

        await widgets.unregisterAllForOwner('p');

        expect(widgets.hasZone('p:owned')).toBe(false);
        expect(widgets.hasType('p:feed')).toBe(false);
        // The row keeps the operator's switch; with its type gone it no
        // longer renders, which the route-cache tests below cover.
        const placements = await widgets.listPlacements({ pluginId: 'p' });
        expect(placements).toHaveLength(1);
        expect(placements[0].enabled).toBe(true);
        // Core zone untouched.
        expect(widgets.hasZone('core-zone')).toBe(true);
    });

    it("is a no-op for ownerId 'core'", async () => {
        const { widgets } = buildWidgetsService();
        widgets.registerZone({ id: 'core-zone', label: 'c', description: 'c', host: 'core' }, 'core');
        await widgets.unregisterAllForOwner('core');
        expect(widgets.hasZone('core-zone')).toBe(true);
    });

    it('is a no-op for empty ownerId', async () => {
        const { widgets } = buildWidgetsService();
        widgets.registerZone({ id: 'core-zone', label: 'c', description: 'c', host: 'core' }, 'core');
        await widgets.unregisterAllForOwner('');
        expect(widgets.hasZone('core-zone')).toBe(true);
    });
});

describe('WidgetsService.restorePluginDefaults', () => {
    it('reverts operator overrides to cached plugin defaults', async () => {
        const { widgets } = buildWidgetsService();
        widgets.registerZone({ id: 'main-after', label: 'm', description: 'm', host: 'core' }, 'core');
        await widgets.registerWidget({
            id: 'p:feed',
            label: 'F',
            description: 'F',
            defaultZoneId: 'main-after',
            defaultRoutes: ['/'],
            defaultOrder: 25,
            defaultTitle: 'Plugin Title',
            defaultDataFetcher: async () => ({})
        }, 'p');

        const [original] = await widgets.listPlacements({ pluginId: 'p' });
        await widgets.updatePlacement(original.id, {
            order: 5,
            routes: ['/operator'],
            title: 'Operator Title'
        });

        const restored = await widgets.restorePluginDefaults(original.id);

        expect(restored).not.toBeNull();
        expect(restored?.order).toBe(25);
        expect(restored?.routes).toEqual(['/']);
        expect(restored?.title).toBe('Plugin Title');
        expect(restored?.enabled).toBe(true);
    });

    it('returns null for an unknown placement id', async () => {
        const { widgets } = buildWidgetsService();
        const result = await widgets.restorePluginDefaults('507f1f77bcf86cd799439011');
        expect(result).toBeNull();
    });

    it('throws on operator-source placements', async () => {
        const { widgets } = buildWidgetsService();
        widgets.registerZone({ id: 'main-after', label: 'm', description: 'm', host: 'core' }, 'core');
        widgets.registerType({
            id: 't',
            label: 'T',
            description: 'T',
            defaultDataFetcher: async () => ({})
        }, 'p');
        const op = await widgets.createPlacement({
            typeId: 't',
            zoneId: 'main-after',
            routes: []
        });

        await expect(widgets.restorePluginDefaults(op.id)).rejects.toThrow(
            /only valid on plugin-source placements/
        );
    });

    it('throws when the plugin defaults cache misses', async () => {
        const { widgets, placements } = buildWidgetsService();
        // Bypass the cache-populating path: write a plugin-source row
        // directly through the placement service.
        const orphan = await placements.ensurePluginPlacement({
            typeId: 'orphan:t',
            zoneId: 'main-after',
            routes: [],
            pluginId: 'orphan-plugin'
        });

        await expect(widgets.restorePluginDefaults(orphan.id)).rejects.toThrow(
            /No cached plugin defaults/
        );
    });
});

describe('WidgetsService.createPlacement', () => {
    it('validates that the widget type exists', async () => {
        const { widgets } = buildWidgetsService();
        widgets.registerZone({ id: 'main-after', label: 'm', description: 'm', host: 'core' }, 'core');

        await expect(widgets.createPlacement({
            typeId: 'unknown:type',
            zoneId: 'main-after',
            routes: []
        })).rejects.toThrow(/Unknown widget type/);
    });

    it('validates that the zone exists', async () => {
        const { widgets } = buildWidgetsService();
        widgets.registerType({
            id: 't',
            label: 'T',
            description: 'T',
            defaultDataFetcher: async () => ({})
        }, 'p');

        await expect(widgets.createPlacement({
            typeId: 't',
            zoneId: 'unknown-zone',
            routes: []
        })).rejects.toThrow(/Unknown zone/);
    });

    it('creates an operator-source placement when both validations pass', async () => {
        const { widgets } = buildWidgetsService();
        widgets.registerZone({ id: 'main-after', label: 'm', description: 'm', host: 'core' }, 'core');
        widgets.registerType({
            id: 't',
            label: 'T',
            description: 'T',
            defaultDataFetcher: async () => ({})
        }, 'p');

        const placement = await widgets.createPlacement({
            typeId: 't',
            zoneId: 'main-after',
            routes: ['/markets']
        });

        expect(placement.source).toBe('operator');
        expect(placement.pluginId).toBeUndefined();
        expect(placement.enabled).toBe(true);
    });
});

describe('WidgetsService.updatePlacement', () => {
    it('rejects an unknown zoneId in the patch', async () => {
        const { widgets } = buildWidgetsService();
        widgets.registerZone({ id: 'main-after', label: 'm', description: 'm', host: 'core' }, 'core');
        widgets.registerType({
            id: 't', label: 'T', description: 'T', defaultDataFetcher: async () => ({})
        }, 'p');
        const placement = await widgets.createPlacement({
            typeId: 't', zoneId: 'main-after', routes: []
        });

        await expect(widgets.updatePlacement(placement.id, { zoneId: 'phantom' }))
            .rejects.toThrow(/Unknown zone/);
    });

    it('returns null for unknown placement ids', async () => {
        const { widgets } = buildWidgetsService();
        const result = await widgets.updatePlacement(
            '507f1f77bcf86cd799439011',
            { order: 10 }
        );
        expect(result).toBeNull();
    });
});

describe('WidgetsService route filters in site-wide zones', () => {
    /**
     * Build a service with one site-wide zone and one page zone, and a
     * widget type to place in them.
     *
     * The root layout draws the site-wide zone and does not render again on
     * an in-page navigation, so a widget limited to some pages there would
     * show on the wrong pages; the page zone accepts route filters.
     *
     * @returns The service under test.
     */
    function buildWithZones() {
        const { widgets } = buildWidgetsService();
        widgets.registerZone({ id: 'site-top', label: 'Site top', description: 's', host: 'site' }, 'core');
        widgets.registerZone({ id: 'main-after', label: 'm', description: 'm', host: 'core' }, 'core');
        widgets.registerType({ id: 't', label: 'T', description: 'T', defaultDataFetcher: async () => ({}) }, 'p');
        return widgets;
    }

    it('refuses to create a placement limited to some pages in a site-wide zone, explaining why', async () => {
        const widgets = buildWithZones();
        const attempt = widgets.createPlacement({ typeId: 't', zoneId: 'site-top', routes: ['/markets'] });
        await expect(attempt).rejects.toBeInstanceOf(RouteFilterOnSiteZoneError);
        await expect(widgets.createPlacement({ typeId: 't', zoneId: 'site-top', routes: ['/markets'] }))
            .rejects.toThrow(SITE_ZONE_ROUTE_FILTER_REASON);
    });

    it('accepts a site-wide placement shown on every page, and route filters in page zones', async () => {
        const widgets = buildWithZones();
        await expect(widgets.createPlacement({ typeId: 't', zoneId: 'site-top', routes: [] })).resolves.toBeTruthy();
        await expect(widgets.createPlacement({ typeId: 't', zoneId: 'main-after', routes: ['/markets'] })).resolves.toBeTruthy();
    });

    it('refuses a patch that adds a route filter to a site-wide placement', async () => {
        const widgets = buildWithZones();
        const placement = await widgets.createPlacement({ typeId: 't', zoneId: 'site-top', routes: [] });
        await expect(widgets.updatePlacement(placement.id, { routes: ['/markets'] }))
            .rejects.toBeInstanceOf(RouteFilterOnSiteZoneError);
    });

    it('refuses a patch that moves a filtered placement into a site-wide zone', async () => {
        const widgets = buildWithZones();
        const placement = await widgets.createPlacement({ typeId: 't', zoneId: 'main-after', routes: ['/markets'] });
        await expect(widgets.updatePlacement(placement.id, { zoneId: 'site-top' }))
            .rejects.toBeInstanceOf(RouteFilterOnSiteZoneError);
    });

    it('accepts a full patch of a site-wide placement that keeps it on every page', async () => {
        // The admin editor sends `routes` on every save, so an empty filter
        // echoed back with another change must still pass.
        const widgets = buildWithZones();
        const placement = await widgets.createPlacement({ typeId: 't', zoneId: 'site-top', routes: [] });
        const updated = await widgets.updatePlacement(placement.id, { zoneId: 'site-top', routes: [], order: 5 });
        expect(updated?.order).toBe(5);
    });

    it('refuses a plugin default placement limited to some pages in a site-wide zone', async () => {
        const widgets = buildWithZones();
        await expect(widgets.registerWidget({
            id: 'p:banner',
            label: 'Banner',
            description: 'Banner',
            defaultZoneId: 'site-top',
            defaultRoutes: ['/markets'],
            defaultDataFetcher: async () => ({})
        }, 'p')).rejects.toBeInstanceOf(RouteFilterOnSiteZoneError);
    });
});

describe('WidgetsService.deletePlacement', () => {
    it('refuses plugin-source placements', async () => {
        const { widgets } = buildWidgetsService();
        widgets.registerZone({ id: 'main-after', label: 'm', description: 'm', host: 'core' }, 'core');
        await widgets.registerWidget({
            id: 'p:feed',
            label: 'F',
            description: 'F',
            defaultZoneId: 'main-after',
            defaultRoutes: [],
            defaultDataFetcher: async () => ({})
        }, 'p');

        const [plugin] = await widgets.listPlacements({ pluginId: 'p' });
        await expect(widgets.deletePlacement(plugin.id)).rejects.toThrow(
            /Plugin-source placements cannot be deleted/
        );
    });

    it('deletes operator-source placements', async () => {
        const { widgets } = buildWidgetsService();
        widgets.registerZone({ id: 'main-after', label: 'm', description: 'm', host: 'core' }, 'core');
        widgets.registerType({
            id: 't', label: 'T', description: 'T', defaultDataFetcher: async () => ({})
        }, 'p');
        const op = await widgets.createPlacement({
            typeId: 't', zoneId: 'main-after', routes: []
        });

        const removed = await widgets.deletePlacement(op.id);
        expect(removed).toBe(true);
        expect(await widgets.findPlacementById(op.id)).toBeNull();
    });

    it('returns false for unknown ids', async () => {
        const { widgets } = buildWidgetsService();
        const removed = await widgets.deletePlacement('507f1f77bcf86cd799439011');
        expect(removed).toBe(false);
    });
});

describe('WidgetsService nesting (layout groups)', () => {
    /**
     * Wire a service with two zones, the layout-group container type, a
     * leaf widget type, and one container placement so child tests have a
     * valid parent to nest under.
     */
    async function setupWithContainer() {
        const ctx = buildWidgetsService();
        ctx.widgets.registerZone({ id: 'main-after', label: 'm', description: 'm', host: 'core' }, 'core');
        ctx.widgets.registerZone({ id: 'footer', label: 'f', description: 'f', host: 'core' }, 'core');
        ctx.widgets.registerType({
            id: 'core:layout-group', label: 'LG', description: 'LG', defaultDataFetcher: async () => ({})
        }, 'core');
        ctx.widgets.registerType({
            id: 't', label: 'T', description: 'T', defaultDataFetcher: async () => ({})
        }, 'p');
        const container = await ctx.widgets.createPlacement({
            typeId: 'core:layout-group', zoneId: 'main-after', routes: []
        });
        return { ...ctx, container };
    }

    it('forces a child into the parent zone and clears its routes', async () => {
        const { widgets, container } = await setupWithContainer();
        const child = await widgets.createPlacement({
            typeId: 't', zoneId: 'footer', parentId: container.id, routes: ['/markets']
        });
        expect(child.parentId).toBe(container.id);
        // Parent's zone wins over the operator-sent zone…
        expect(child.zoneId).toBe('main-after');
        // …and the container governs route visibility, so the child's own
        // route filter is cleared.
        expect(child.routes).toEqual([]);
    });

    it('rejects a parent that is not a layout group', async () => {
        const { widgets } = await setupWithContainer();
        const plain = await widgets.createPlacement({ typeId: 't', zoneId: 'main-after', routes: [] });
        await expect(widgets.createPlacement({
            typeId: 't', zoneId: 'main-after', parentId: plain.id, routes: []
        })).rejects.toThrow(/not a layout group/);
    });

    it('rejects a non-existent parent', async () => {
        const { widgets } = await setupWithContainer();
        await expect(widgets.createPlacement({
            typeId: 't', zoneId: 'main-after', parentId: '507f1f77bcf86cd799439011', routes: []
        })).rejects.toThrow(/does not exist/);
    });

    it('refuses to nest a layout group inside another container', async () => {
        const { widgets, container } = await setupWithContainer();
        await expect(widgets.createPlacement({
            typeId: 'core:layout-group', zoneId: 'main-after', parentId: container.id, routes: []
        })).rejects.toThrow(/cannot be nested/);
    });

    it('detaches children back to the zone when their container is deleted', async () => {
        const { widgets, container } = await setupWithContainer();
        const child = await widgets.createPlacement({
            typeId: 't', zoneId: 'main-after', parentId: container.id, routes: []
        });

        const removed = await widgets.deletePlacement(container.id);
        expect(removed).toBe(true);

        // The child survives the container's deletion, relocated to the
        // zone with its parent link cleared.
        const survivor = await widgets.findPlacementById(child.id);
        expect(survivor).not.toBeNull();
        expect(survivor?.parentId).toBeUndefined();
    });

    it('gives a detached child the container routes so it does not go site-wide', async () => {
        const { widgets } = await setupWithContainer();
        // A container scoped to one page. Its children are stored with an
        // empty route filter because the container decides where the group
        // renders.
        const scoped = await widgets.createPlacement({
            typeId: 'core:layout-group', zoneId: 'main-after', routes: ['/markets']
        });
        const child = await widgets.createPlacement({
            typeId: 't', zoneId: 'main-after', parentId: scoped.id, routes: []
        });
        expect(child.routes).toEqual([]);

        await widgets.deletePlacement(scoped.id);

        // An empty filter on a top-level row means every route, so the
        // child has to inherit the container's filter rather than keep the
        // empty one it was stored with.
        const survivor = await widgets.findPlacementById(child.id);
        expect(survivor?.parentId).toBeUndefined();
        expect(survivor?.routes).toEqual(['/markets']);
    });

    it('gives a row detached by patch the container routes', async () => {
        const { widgets } = await setupWithContainer();
        const scoped = await widgets.createPlacement({
            typeId: 'core:layout-group', zoneId: 'main-after', routes: ['/markets']
        });
        const child = await widgets.createPlacement({
            typeId: 't', zoneId: 'main-after', parentId: scoped.id, routes: []
        });

        // Detaching through the API rather than by deleting the container
        // hits the same trap: the stored empty filter would read as every
        // route once the row stands on its own.
        const detached = await widgets.updatePlacement(child.id, { parentId: null });
        expect(detached?.parentId).toBeUndefined();
        expect(detached?.routes).toEqual(['/markets']);
    });

    it('lets a route filter sent with the detach patch win over the container', async () => {
        const { widgets } = await setupWithContainer();
        const scoped = await widgets.createPlacement({
            typeId: 'core:layout-group', zoneId: 'main-after', routes: ['/markets']
        });
        const child = await widgets.createPlacement({
            typeId: 't', zoneId: 'main-after', parentId: scoped.id, routes: []
        });

        // The inheritance is only a fallback. A caller that states where
        // the row should render is the authority on it.
        const detached = await widgets.updatePlacement(child.id, {
            parentId: null, routes: ['/tools/*']
        });
        expect(detached?.routes).toEqual(['/tools/*']);
    });

    it('refuses to put a route filter on a row that stays nested', async () => {
        const { widgets, container } = await setupWithContainer();
        const child = await widgets.createPlacement({
            typeId: 't', zoneId: 'main-after', parentId: container.id, routes: []
        });

        // The container decides where the group renders, so a filter on a
        // still-nested row would be stored and then ignored. Refusing the
        // write is what keeps the caller from believing it took effect.
        await expect(widgets.updatePlacement(child.id, { routes: ['/markets'] }))
            .rejects.toThrow(/cannot carry its own routes/);

        const unchanged = await widgets.findPlacementById(child.id);
        expect(unchanged?.routes).toEqual([]);
    });

    it('refuses a route filter sent alongside the row\'s current parentId', async () => {
        const { widgets, container } = await setupWithContainer();
        const child = await widgets.createPlacement({
            typeId: 't', zoneId: 'main-after', parentId: container.id, routes: []
        });

        // A client that PATCHes a full editable representation echoes the
        // parent back unchanged. The row still ends up nested, so it is
        // the same refusal as above rather than a silent 200 that drops
        // the filter on the way through the attach branch.
        await expect(widgets.updatePlacement(child.id, {
            parentId: container.id, routes: ['/markets']
        })).rejects.toThrow(/cannot carry its own routes/);

        const unchanged = await widgets.findPlacementById(child.id);
        expect(unchanged?.routes).toEqual([]);
    });

    it('refuses a route filter sent alongside a parentId that attaches the row', async () => {
        const { widgets, container } = await setupWithContainer();
        const loose = await widgets.createPlacement({
            typeId: 't', zoneId: 'main-after', routes: []
        });

        // Attaching a top-level row while stating a filter leaves it
        // nested too, so the filter would be dropped by the attach branch.
        await expect(widgets.updatePlacement(loose.id, {
            parentId: container.id, routes: ['/markets']
        })).rejects.toThrow(/cannot carry its own routes/);

        const unchanged = await widgets.findPlacementById(loose.id);
        expect(unchanged?.parentId).toBeUndefined();
    });

    it('accepts a route filter when the same patch detaches the row', async () => {
        const { widgets, container } = await setupWithContainer();
        const child = await widgets.createPlacement({
            typeId: 't', zoneId: 'main-after', parentId: container.id, routes: []
        });

        // Detaching in the same patch is the supported way to scope a row
        // that is currently nested.
        const detached = await widgets.updatePlacement(child.id, {
            parentId: null, routes: ['/markets']
        });
        expect(detached?.parentId).toBeUndefined();
        expect(detached?.routes).toEqual(['/markets']);
    });

    it('leaves a stored nested filter alone when the container is deleted', async () => {
        const { widgets, placements } = await setupWithContainer();
        const scoped = await widgets.createPlacement({
            typeId: 'core:layout-group', zoneId: 'main-after', routes: ['/markets/**']
        });
        const child = await widgets.createPlacement({
            typeId: 't', zoneId: 'main-after', parentId: scoped.id, routes: []
        });
        // Written straight through the placement service, bypassing the
        // guard above, because rows in this shape predate it. Both filters
        // apply while the row is nested, so it renders on one page only.
        await placements.update(child.id, { routes: ['/markets/btc'] });

        await widgets.deletePlacement(scoped.id);

        // Inheriting `/markets/**` here would widen the row from one page
        // to every market page, so its own filter has to survive.
        const survivor = await widgets.findPlacementById(child.id);
        expect(survivor?.parentId).toBeUndefined();
        expect(survivor?.routes).toEqual(['/markets/btc']);
    });

    it('leaves a stored nested filter alone when the row is detached by patch', async () => {
        const { widgets, placements } = await setupWithContainer();
        const scoped = await widgets.createPlacement({
            typeId: 'core:layout-group', zoneId: 'main-after', routes: ['/markets/**']
        });
        const child = await widgets.createPlacement({
            typeId: 't', zoneId: 'main-after', parentId: scoped.id, routes: []
        });
        await placements.update(child.id, { routes: ['/markets/btc'] });

        const detached = await widgets.updatePlacement(child.id, { parentId: null });
        expect(detached?.routes).toEqual(['/markets/btc']);
    });

    it('leaves a top-level row alone when it is detached with no parent', async () => {
        const { widgets } = await setupWithContainer();
        const row = await widgets.createPlacement({
            typeId: 't', zoneId: 'main-after', routes: []
        });

        // A no-op detach on a row that was never nested must not invent a
        // filter — an empty one here genuinely means every route.
        const patched = await widgets.updatePlacement(row.id, { parentId: null });
        expect(patched?.routes).toEqual([]);
    });
});

describe('WidgetsService.fetchWidgetsForRoute', () => {
    it('resolves placements through the SSR resolver, applying route filters', async () => {
        const { widgets } = buildWidgetsService();
        widgets.registerZone({ id: 'main-after', label: 'm', description: 'm', host: 'core' }, 'core');
        await widgets.registerWidget({
            id: 'p:home',
            label: 'Home',
            description: 'Home',
            defaultZoneId: 'main-after',
            defaultRoutes: ['/'],
            defaultDataFetcher: async () => ({ kind: 'home' })
        }, 'p');
        await widgets.registerWidget({
            id: 'p:markets',
            label: 'Markets',
            description: 'Markets',
            defaultZoneId: 'main-after',
            defaultRoutes: ['/markets'],
            defaultDataFetcher: async () => ({ kind: 'markets' })
        }, 'p');

        const home = await widgets.fetchWidgetsForRoute('/');
        expect(home.map(w => w.id)).toEqual(['p:home']);

        const markets = await widgets.fetchWidgetsForRoute('/markets');
        expect(markets.map(w => w.id)).toEqual(['p:markets']);
    });

    /**
     * Register one plugin widget on `/` whose fetcher is a spy, so tests
     * can count how often resolution actually ran.
     *
     * @returns The wired service and the fetcher spy.
     */
    async function setupHomeWidget() {
        const { widgets } = buildWidgetsService();
        widgets.registerZone({ id: 'main-after', label: 'm', description: 'm', host: 'core' }, 'core');
        const fetcher = vi.fn(async () => ({ kind: 'home' }));
        await widgets.registerWidget({
            id: 'p:home',
            label: 'Home',
            description: 'Home',
            defaultZoneId: 'main-after',
            defaultRoutes: ['/'],
            defaultDataFetcher: fetcher
        }, 'p');
        return { widgets, fetcher };
    }

    it('serves a repeat request for the same route from the cache', async () => {
        const { widgets, fetcher } = await setupHomeWidget();

        await widgets.fetchWidgetsForRoute('/');
        await widgets.fetchWidgetsForRoute('/');
        expect(fetcher).toHaveBeenCalledTimes(1);
    });

    it('shows a placement edit on the next request instead of after expiry', async () => {
        const { widgets } = await setupHomeWidget();
        expect((await widgets.fetchWidgetsForRoute('/')).map(w => w.id)).toEqual(['p:home']);

        const [row] = await widgets.listPlacements({ pluginId: 'p' });
        await widgets.updatePlacement(row.id, { enabled: false });
        expect(await widgets.fetchWidgetsForRoute('/')).toEqual([]);
    });

    it('drops a disabled plugin\'s widgets on the next request', async () => {
        const { widgets } = await setupHomeWidget();
        expect((await widgets.fetchWidgetsForRoute('/')).map(w => w.id)).toEqual(['p:home']);

        await widgets.unregisterAllForOwner('p');
        expect(await widgets.fetchWidgetsForRoute('/')).toEqual([]);
    });

    /**
     * Guards against one visitor's data being served to the next: a
     * per-visitor fetcher must run on every request even while the route's
     * shared result is cached.
     */
    it('runs a per-visitor fetcher on every request with that request\'s visitor', async () => {
        const { widgets } = buildWidgetsService();
        widgets.registerZone({ id: 'main-after', label: 'm', description: 'm', host: 'core' }, 'core');
        const fetcher = vi.fn(async (_route: string, _params: Record<string, string>, _placement?: unknown, visitor?: { headers: Record<string, unknown> }) => ({
            country: visitor?.headers['cf-ipcountry'] ?? null
        }));
        await widgets.registerWidget({
            id: 'p:personal',
            label: 'Personal',
            description: 'Personal',
            defaultZoneId: 'main-after',
            defaultRoutes: ['/'],
            defaultDataFetcher: fetcher,
            perVisitor: true
        }, 'p');

        const first = await widgets.fetchWidgetsForRoute('/', {}, 'en', { headers: { 'cf-ipcountry': 'IR' } });
        const second = await widgets.fetchWidgetsForRoute('/', {}, 'en', { headers: { 'cf-ipcountry': 'DE' } });

        expect(fetcher).toHaveBeenCalledTimes(2);
        expect(first[0].data).toEqual({ country: 'IR' });
        expect(second[0].data).toEqual({ country: 'DE' });
    });

    it('refuses a type that is both per-visitor and embeddable', () => {
        const { widgets } = buildWidgetsService();
        expect(() => widgets.registerType({
            id: 'p:both',
            label: 'Both',
            description: 'Both',
            defaultDataFetcher: async () => ({}),
            perVisitor: true,
            embeddable: true
        }, 'p')).toThrow(/per-visitor and embeddable/);
    });

    it('makes a per-visitor type non-embeddable by default', () => {
        const { widgets } = buildWidgetsService();
        widgets.registerType({
            id: 'p:personal-default',
            label: 'Personal',
            description: 'Personal',
            defaultDataFetcher: async () => ({}),
            perVisitor: true
        }, 'p');

        const record = widgets.listTypes().groups.flatMap(g => g.types).find(t => t.id === 'p:personal-default');
        expect(record?.embeddable).toBe(false);
    });
});

describe('WidgetsService zone layout', () => {
    /**
     * Resolve a single zone record from the snapshot by id, across all
     * host tracks — the snapshot groups zones by host so a flat find is
     * the cleanest way to assert on one zone's merged layout.
     */
    function findZone(widgets: WidgetsService, zoneId: string) {
        return widgets.listZones().tracks.flatMap(t => t.zones).find(z => z.id === zoneId);
    }

    it('defaults a vertical zone to a stacked column layout when no override exists', () => {
        const { widgets } = buildWidgetsService();
        widgets.registerZone(
            { id: 'main-after', label: 'After', description: 'd', host: 'core', layout: 'vertical' },
            'core'
        );

        const zone = findZone(widgets, 'main-after');
        expect(zone?.layoutConfig.flexDirection).toBe('column');
        expect(zone?.layoutConfig.preset).toBe('column');
    });

    it('persists an operator override and merges it into the snapshot', async () => {
        const { widgets } = buildWidgetsService();
        widgets.registerZone(
            { id: 'main-after', label: 'After', description: 'd', host: 'core', layout: 'vertical' },
            'core'
        );

        const stored = await widgets.setZoneLayout('main-after', {
            preset: 'row-center',
            flexDirection: 'row',
            justifyContent: 'center',
            alignItems: 'center',
            flexWrap: 'nowrap',
            gap: 'lg',
            collapseBelow: 'mobile-lg'
        });
        expect(stored.flexDirection).toBe('row');
        expect(stored.collapseBelow).toBe('mobile-lg');

        const zone = findZone(widgets, 'main-after');
        expect(zone?.layoutConfig.flexDirection).toBe('row');
        expect(zone?.layoutConfig.justifyContent).toBe('center');
        expect(zone?.layoutConfig.gap).toBe('lg');
        expect(zone?.layoutConfig.preset).toBe('row-center');
        expect(zone?.layoutConfig.collapseBelow).toBe('mobile-lg');
    });

    it('rejects a layout write for an unregistered zone', async () => {
        const { widgets } = buildWidgetsService();
        await expect(
            widgets.setZoneLayout('no-such-zone', {
                flexDirection: 'row',
                justifyContent: 'flex-start',
                alignItems: 'center',
                flexWrap: 'nowrap',
                gap: 'md'
            })
        ).rejects.toThrow();
    });
});
