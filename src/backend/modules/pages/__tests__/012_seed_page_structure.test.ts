/**
 * @fileoverview Tests for migration `012_seed_page_structure`.
 *
 * The migration runs against production's standalone MongoDB, where nothing
 * is rolled back, so these pin that it reproduces today's sections exactly,
 * places a page by any address it answers at, and changes nothing when it is
 * run a second time or after an admin has already built the structure.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { ObjectId } from 'mongodb';
import type { IMigrationContext } from '@/types';
import { migration } from '../migrations/012_seed_page_structure.js';
import { createMockDatabaseService } from '../../../tests/vitest/mocks/database-service.js';

const STRUCTURE = 'module_pages_structure_roots';

describe('migration 012_seed_page_structure', () => {
    let database: ReturnType<typeof createMockDatabaseService>;
    let context: IMigrationContext;

    /**
     * Store a page document.
     *
     * @param contentId - The page's content id, or null for a page not yet adopted.
     * @param slug - The page's address.
     * @param extra - Other fields, such as `oldSlugs` or `deletedAt`.
     */
    async function addPage(contentId: string | null, slug: string, extra: Record<string, unknown> = {}): Promise<void> {
        await database.getCollection('pages').insertOne({ ...(contentId ? { contentId } : {}), slug, oldSlugs: [], ...extra });
    }

    /**
     * Store the Articles menu container and one entry per link under it.
     *
     * @param entries - The entries as `[label, url, order]`.
     * @param description - The container's description, when it has one.
     */
    async function addArticlesMenu(entries: Array<[string, string, number]>, description?: string): Promise<void> {
        const containerId = new ObjectId();
        const nodes = database.getCollection('menu_nodes');
        await nodes.insertOne({ _id: containerId, namespace: 'main', label: 'Articles', url: '/articles', order: 30, parent: null, enabled: true, ...(description ? { description } : {}) });
        for (const [label, url, order] of entries) {
            await nodes.insertOne({ _id: new ObjectId(), namespace: 'main', label, url, order, parent: containerId, enabled: true });
        }
    }

    /** Read the stored roots by address. */
    function rootAt(url: string): Record<string, any> | undefined {
        return database.getCollectionData(STRUCTURE).find((root: Record<string, any>) => root.url === url);
    }

    beforeEach(() => {
        database = createMockDatabaseService();
        context = { database } as unknown as IMigrationContext;
    });

    it('has an id matching its filename', () => {
        expect(migration.id).toBe('012_seed_page_structure');
    });

    it('places every page under /tools/ beneath a Tools root that serves no landing page', async () => {
        await addPage('whales', '/tools/whales');
        await addPage('converter', '/tools/address-converter');
        await addPage('about', '/about');

        await migration.up(context);

        expect(rootAt('/tools')).toMatchObject({
            label: 'Tools',
            servesLandingPage: false,
            pageIds: ['converter', 'whales']
        });
        expect(rootAt('/tools')?.rootId).toMatch(/^[0-9a-f-]{36}$/);
        expect(rootAt('/articles')).toBeUndefined();
    });

    /**
     * The whole point of the structure is that the address does not decide
     * the section, so an Articles entry outside `/articles/` must be placed.
     */
    it('places the pages the Articles menu links to, in menu order, whatever their addresses', async () => {
        await addPage('permissions', '/articles/tron-energy-rental-permissions');
        await addPage('signals', '/tron-permission-id-lending-pool-signals');
        await addPage('moved', '/articles/new-address', { oldSlugs: ['/articles/old-address'] });
        await addArticlesMenu([
            ['Lending Pool Signals', '/tron-permission-id-lending-pool-signals', 10],
            ['Energy Rental Permissions', '/articles/tron-energy-rental-permissions', 0],
            ['Moved', '/articles/old-address', 20],
            ['Dead link', '/articles/nothing-here', 30]
        ]);

        await migration.up(context);

        expect(rootAt('/articles')).toMatchObject({
            label: 'Articles',
            servesLandingPage: true,
            pageIds: ['permissions', 'signals', 'moved']
        });
        expect(rootAt('/articles')?.description).toMatch(/TRON network/);
    });

    it('keeps the menu container description when it has one', async () => {
        await addPage('a', '/articles/a');
        await addArticlesMenu([['A', '/articles/a', 0]], 'Our own words.');

        await migration.up(context);

        expect(rootAt('/articles')?.description).toBe('Our own words.');
    });

    it('leaves out deleted pages and pages with no content id', async () => {
        await addPage('gone', '/tools/gone', { deletedAt: new Date() });
        await addPage(null, '/tools/legacy');
        await addPage('live', '/tools/live');

        await migration.up(context);

        expect(rootAt('/tools')?.pageIds).toEqual(['live']);
    });

    /**
     * The tools module proposes every bootstrapped tool page under `/tools`,
     * and `placeUnderRoot` leaves such a page unplaced while no root holds
     * that address, so the Tools root has to exist even on an installation
     * with no tool page yet.
     */
    it('creates the Tools root even when no page belongs under it, and no Articles root', async () => {
        await addPage('about', '/about');

        await migration.up(context);

        expect(rootAt('/tools')).toMatchObject({ label: 'Tools', servesLandingPage: false, pageIds: [] });
        expect(rootAt('/articles')).toBeUndefined();
    });

    it('changes nothing when run a second time', async () => {
        await addPage('whales', '/tools/whales');
        await addPage('a', '/articles/a');
        await addArticlesMenu([['A', '/articles/a', 0]]);

        await migration.up(context);
        const first = JSON.stringify(database.getCollectionData(STRUCTURE));
        await migration.up(context);

        expect(JSON.stringify(database.getCollectionData(STRUCTURE))).toBe(first);
    });

    /** A page has one place, so a page an admin already placed is not placed again. */
    it('leaves a root an admin already made as it is, and does not place its pages again', async () => {
        await addPage('whales', '/tools/whales');
        await addPage('converter', '/tools/address-converter');
        await database.getCollection(STRUCTURE).insertOne({
            rootId: 'by-hand', label: 'Guides', url: '/guides', description: '', servesLandingPage: true, order: 5, pageIds: ['whales']
        });

        await migration.up(context);

        expect(rootAt('/guides')?.pageIds).toEqual(['whales']);
        expect(rootAt('/tools')?.pageIds).toEqual(['converter']);
    });
});
