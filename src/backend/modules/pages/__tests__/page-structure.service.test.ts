/// <reference types="vitest" />

/**
 * @fileoverview Tests for the page structure service.
 *
 * The structure decides two things visitors and search engines see: a page's
 * breadcrumb trail and the cards on a root's landing page. These tests pin
 * that both follow the page's content id and never its address, that a page
 * has one place, and that nothing a visitor cannot reach is ever listed.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { IPage, IPublicPage, IPublicPageTranslationMetadata } from '@/types';
import { PageStructureService } from '../services/page-structure.service.js';
import { PageStructureError } from '../services/PageStructureError.js';
import { createMockDatabaseService } from '../../../tests/vitest/mocks/database-service.js';

const mockLogger: any = {
    info: () => {},
    warn: vi.fn(),
    error: () => {},
    debug: () => {},
    child: () => mockLogger
};

/** Build the latest edit of a page as the page service returns it to an admin. */
function makePage(id: string, slug: string, title: string, updatedAt = '2026-01-01T00:00:00.000Z', deleted = false): IPage {
    return {
        contentId: id,
        title,
        slug,
        oldSlugs: [],
        content: '',
        description: `About ${title}`,
        published: true,
        authorId: null,
        createdAt: new Date('2025-01-01T00:00:00.000Z'),
        updatedAt: new Date(updatedAt),
        ...(deleted ? { deletedAt: new Date('2026-02-01T00:00:00.000Z') } : {})
    };
}

describe('PageStructureService', () => {
    let mockDatabase: ReturnType<typeof createMockDatabaseService>;
    let service: PageStructureService;
    /** Every page by content id, at its latest edit. */
    let pagesById: Map<string, IPage>;
    /** Content ids of the pages visitors can reach. */
    let servedIds: Set<string>;
    /** Addresses a page holds, for the landing page address check. */
    let heldSlugs: Set<string>;
    /** Published translations, keyed `language:slug`. */
    let translations: Map<string, IPublicPageTranslationMetadata>;

    /**
     * Add a page to the fake page service.
     *
     * @param page - The page's latest edit.
     * @param served - Whether visitors can reach it.
     */
    function addPage(page: IPage, served = true): void {
        pagesById.set(page.contentId as string, page);
        if (served) {
            servedIds.add(page.contentId as string);
        }
    }

    beforeEach(() => {
        PageStructureService.resetForTests();
        mockLogger.warn.mockClear();
        mockDatabase = createMockDatabaseService();
        pagesById = new Map();
        servedIds = new Set();
        heldSlugs = new Set();
        translations = new Map();

        PageStructureService.setDependencies({
            database: mockDatabase,
            pages: {
                /** Answer a page's latest edit, or null when no page has the id. */
                getPageById: async (id: string) => pagesById.get(id) ?? null,
                /** Answer one entry per id, null where visitors cannot reach the page. */
                getPublicPages: async (ids: ReadonlyArray<string>): Promise<Array<IPublicPage | null>> => ids.map((id) => {
                    const page = pagesById.get(id);
                    return page && servedIds.has(id)
                        ? { id, slug: page.slug, title: page.title, description: page.description ?? '', keywords: [], body: '', updatedAt: page.updatedAt }
                        : null;
                }),
                /** Report a holder for the addresses a test marked as held. */
                findPageHoldingSlug: async (slug: string) => (heldSlugs.has(slug)
                    ? { page: makePage('held', slug, 'Held'), holds: 'slug' as const }
                    : null),
                /** Treat the API routes as reserved, as the default blacklist does. */
                isSlugBlacklisted: async (slug: string) => /^\/api(\/|$)/.test(slug)
            },
            translations: {
                /** Answer the stored translation, or null when the page has none in the language. */
                getPublicTranslationMetadata: async (slug: string, language: string) => translations.get(`${language}:${slug}`) ?? null
            },
            logger: mockLogger
        });
        service = PageStructureService.getInstance();
    });

    describe('createRoot', () => {
        it('creates a root that serves its landing page by default, after the existing roots', async () => {
            const first = await service.createRoot({ label: '  Tools ', url: '/tools', servesLandingPage: false });
            const second = await service.createRoot({ label: 'Articles', url: '/articles', description: ' Guides. ' });

            expect(first).toMatchObject({ label: 'Tools', url: '/tools', description: '', servesLandingPage: false, order: 10, pages: [] });
            expect(second).toMatchObject({ label: 'Articles', description: 'Guides.', servesLandingPage: true, order: 20 });
            expect(second.id).toMatch(/^[0-9a-f-]{36}$/);
            expect(mockDatabase.getCollectionData('module_pages_structure_roots')).toHaveLength(2);
        });

        it.each([
            ['no leading slash', 'articles'],
            ['upper case', '/Articles'],
            ['the home page', '/'],
            ['an empty part', '/a//b'],
            ['a trailing slash', '/articles/'],
            ['a space', '/my articles']
        ])('refuses an address with %s', async (_case, url) => {
            await expect(service.createRoot({ label: 'X', url })).rejects.toThrow(/must look like \/articles/);
        });

        it('refuses a root with no name', async () => {
            await expect(service.createRoot({ label: '   ', url: '/x' })).rejects.toThrow('A root needs a name');
        });

        it('refuses an address another root already uses, naming that root', async () => {
            await service.createRoot({ label: 'Articles', url: '/articles' });
            await expect(service.createRoot({ label: 'Guides', url: '/articles' })).rejects.toThrow('The root "Articles" already uses /articles');
        });

        it('refuses a reserved address', async () => {
            await expect(service.createRoot({ label: 'API', url: '/api' })).rejects.toThrow('reserved address');
        });

        /**
         * The page route serves a CMS page before a landing page, so a root
         * serving its own landing page at a page's address would never show.
         */
        it('refuses to serve a landing page at an address a page holds, and allows the root without one', async () => {
            heldSlugs.add('/guides');
            await expect(service.createRoot({ label: 'Guides', url: '/guides' })).rejects.toThrow('A page already holds /guides');

            const root = await service.createRoot({ label: 'Guides', url: '/guides', servesLandingPage: false });
            expect(root.servesLandingPage).toBe(false);
        });

        it('refuses a landing page switch that is not a boolean', async () => {
            await expect(
                service.createRoot({ label: 'X', url: '/x', servesLandingPage: 'false' as unknown as boolean })
            ).rejects.toThrow('servesLandingPage must be true or false');
        });

        it('stores a trimmed search title, and an empty one when none is given', async () => {
            const plain = await service.createRoot({ label: 'Tools', url: '/tools', servesLandingPage: false });
            const titled = await service.createRoot({ label: 'Articles', url: '/articles', seoTitle: '  TRON Guides | TronRelic ' });

            expect(plain.seoTitle).toBe('');
            expect(titled.seoTitle).toBe('TRON Guides | TronRelic');
        });

        it.each([
            ['a control character', 'Line one\nLine two'],
            ['more characters than the limit', 'x'.repeat(121)],
            ['a value that is not text', 42 as unknown as string]
        ])('refuses a search title with %s', async (_case, seoTitle) => {
            const error = await service.createRoot({ label: 'Articles', url: '/articles', seoTitle }).catch((caught) => caught);
            expect(error).toBeInstanceOf(PageStructureError);
            expect(error.code).toBe('invalid');
        });

        it('throws a PageStructureError coded invalid for bad input', async () => {
            const error = await service.createRoot({ label: '', url: '/x' }).catch((caught) => caught);
            expect(error).toBeInstanceOf(PageStructureError);
            expect(error.code).toBe('invalid');
        });
    });

    describe('updateRoot', () => {
        it('changes only the fields sent and keeps the pages', async () => {
            addPage(makePage('a', '/p/a', 'A'));
            const root = await service.createRoot({ label: 'Articles', url: '/articles' });
            await service.setRootPages(root.id, ['a']);

            const updated = await service.updateRoot(root.id, { label: 'Guides', description: 'New text' });

            expect(updated).toMatchObject({ label: 'Guides', url: '/articles', description: 'New text', servesLandingPage: true });
            expect(updated.pages.map((page) => page.id)).toEqual(['a']);
        });

        it('keeps the search title when it is not sent, and clears it when an empty one is sent', async () => {
            const root = await service.createRoot({ label: 'Articles', url: '/articles', seoTitle: 'TRON Guides | TronRelic' });

            await expect(service.updateRoot(root.id, { label: 'Guides' })).resolves.toMatchObject({ seoTitle: 'TRON Guides | TronRelic' });
            await expect(service.updateRoot(root.id, { seoTitle: '' })).resolves.toMatchObject({ seoTitle: '' });
        });

        it('answers not-found for a root that does not exist', async () => {
            const error = await service.updateRoot('missing', { label: 'X' }).catch((caught) => caught);
            expect(error).toBeInstanceOf(PageStructureError);
            expect(error.code).toBe('not-found');
        });

        /** An unrelated edit must not be refused because a page took the address afterwards. */
        it('does not re-check the address when neither it nor the landing page switch changes', async () => {
            const root = await service.createRoot({ label: 'Articles', url: '/articles' });
            heldSlugs.add('/articles');

            await expect(service.updateRoot(root.id, { label: 'Guides' })).resolves.toMatchObject({ label: 'Guides' });
        });

        it('re-checks the address when the landing page is switched on', async () => {
            heldSlugs.add('/guides');
            const root = await service.createRoot({ label: 'Guides', url: '/guides', servesLandingPage: false });

            await expect(service.updateRoot(root.id, { servesLandingPage: true })).rejects.toThrow('A page already holds /guides');
        });

        it('lets a root keep its own address when another field changes with it', async () => {
            const root = await service.createRoot({ label: 'Articles', url: '/articles' });
            await expect(service.updateRoot(root.id, { url: '/articles', servesLandingPage: false })).resolves.toMatchObject({ servesLandingPage: false });
        });
    });

    describe('deleteRoot', () => {
        it('removes the root and leaves its pages unplaced', async () => {
            addPage(makePage('a', '/p/a', 'A'));
            const root = await service.createRoot({ label: 'Articles', url: '/articles' });
            await service.setRootPages(root.id, ['a']);

            await service.deleteRoot(root.id);

            expect(await service.listRoots()).toEqual([]);
            expect(await service.getTrail('a')).toEqual([]);
        });

        it('answers not-found for a root that does not exist', async () => {
            await expect(service.deleteRoot('missing')).rejects.toMatchObject({ code: 'not-found' });
        });
    });

    describe('setRootPages', () => {
        it('stores the pages in the order given, dropping repeats', async () => {
            addPage(makePage('a', '/p/a', 'A'));
            addPage(makePage('b', '/articles/b', 'B'));
            const root = await service.createRoot({ label: 'Articles', url: '/articles' });

            const updated = await service.setRootPages(root.id, ['b', 'a', 'b']);

            expect(updated.pages.map((page) => page.id)).toEqual(['b', 'a']);
        });

        it('refuses a page id no page has, without changing the root', async () => {
            addPage(makePage('a', '/p/a', 'A'));
            const root = await service.createRoot({ label: 'Articles', url: '/articles' });
            await service.setRootPages(root.id, ['a']);

            await expect(service.setRootPages(root.id, ['a', 'ghost'])).rejects.toThrow('No page has the id ghost');
            expect((await service.listRoots())[0].pages.map((page) => page.id)).toEqual(['a']);
        });

        /** A page has one trail, so it can sit under one root only. */
        it('moves a page out of the root it was under', async () => {
            addPage(makePage('a', '/tools/a', 'A'));
            addPage(makePage('b', '/tools/b', 'B'));
            const tools = await service.createRoot({ label: 'Tools', url: '/tools', servesLandingPage: false });
            const articles = await service.createRoot({ label: 'Articles', url: '/articles' });
            await service.setRootPages(tools.id, ['a', 'b']);

            await service.setRootPages(articles.id, ['a']);

            const roots = await service.listRoots();
            expect(roots.find((root) => root.id === tools.id)?.pages.map((page) => page.id)).toEqual(['b']);
            expect(roots.find((root) => root.id === articles.id)?.pages.map((page) => page.id)).toEqual(['a']);
            expect(await service.getTrail('a')).toEqual([{ label: 'Articles', url: '/articles' }]);
        });

        /**
         * Two admins, or two browser tabs, can save two roots at the same
         * moment and each place the same page. Removal reads the stored list
         * rather than the snapshot taken before the save, so the page can
         * never end up listed on two landing pages with one trail picked
         * arbitrarily. Which root keeps it is not defined; that it is at most
         * one is.
         */
        it('never leaves a page under two roots when two saves place it at once', async () => {
            addPage(makePage('a', '/p/a', 'A'));
            const articles = await service.createRoot({ label: 'Articles', url: '/articles' });
            const tools = await service.createRoot({ label: 'Tools', url: '/tools', servesLandingPage: false });

            await Promise.all([
                service.setRootPages(articles.id, ['a']),
                service.setRootPages(tools.id, ['a'])
            ]);

            const holders = mockDatabase
                .getCollectionData('module_pages_structure_roots')
                .filter((root: any) => root.pageIds.includes('a'));
            expect(holders.length).toBeLessThanOrEqual(1);
        });

        /**
         * Only added pages must exist, so one unreadable page already in the
         * list does not stop the admin from reordering or removing the others.
         */
        it('does not refuse a reorder because a page already under the root can no longer be read', async () => {
            addPage(makePage('a', '/p/a', 'A'));
            addPage(makePage('b', '/p/b', 'B'));
            const root = await service.createRoot({ label: 'Articles', url: '/articles' });
            await service.setRootPages(root.id, ['a', 'b']);
            pagesById.delete('a');

            await service.setRootPages(root.id, ['b', 'a']);

            expect(mockDatabase.getCollectionData('module_pages_structure_roots')[0].pageIds).toEqual(['b', 'a']);
        });

        it('refuses anything that is not a list of ids', async () => {
            const root = await service.createRoot({ label: 'Articles', url: '/articles' });
            await expect(service.setRootPages(root.id, undefined as unknown as string[])).rejects.toThrow('must be a list of page ids');
            await expect(service.setRootPages(root.id, ['a', 7 as unknown as string])).rejects.toThrow('must be a list of page ids');
        });
    });

    describe('placeUnderRoot', () => {
        /** The step that places a newly proposed page, such as a tool page created from a Bootstrap tab. */
        it('adds the page to the end of the root at the address and reports that root', async () => {
            addPage(makePage('a', '/tools/a', 'A'));
            addPage(makePage('new', '/tools/new', 'New'), false);
            const tools = await service.createRoot({ label: 'Tools', url: '/tools', servesLandingPage: false });
            await service.setRootPages(tools.id, ['a']);

            const placed = await service.placeUnderRoot('/tools', 'new');

            expect(placed).toEqual({ label: 'Tools', url: '/tools' });
            expect(mockDatabase.getCollectionData('module_pages_structure_roots')[0].pageIds).toEqual(['a', 'new']);
            expect(await service.getTrail('new')).toEqual([{ label: 'Tools', url: '/tools' }]);
        });

        /**
         * A component names its root without knowing whether an admin kept
         * it, so a missing root must leave the page unplaced, not fail.
         */
        it('places nothing and answers null when no root has the address', async () => {
            addPage(makePage('new', '/tools/new', 'New'), false);
            await service.createRoot({ label: 'Articles', url: '/articles' });

            expect(await service.placeUnderRoot('/tools', 'new')).toBeNull();
            expect(await service.getTrail('new')).toEqual([]);
        });

        /** Placement at creation is a default; it must never undo an admin's choice. */
        it('leaves a page where it is when it already sits under a root', async () => {
            addPage(makePage('a', '/p/a', 'A'));
            const articles = await service.createRoot({ label: 'Articles', url: '/articles' });
            await service.createRoot({ label: 'Tools', url: '/tools', servesLandingPage: false });
            await service.setRootPages(articles.id, ['a']);

            const placed = await service.placeUnderRoot('/tools', 'a');

            expect(placed).toEqual({ label: 'Articles', url: '/articles' });
            const tools = (await service.listRoots()).find((root) => root.url === '/tools');
            expect(tools?.pages).toEqual([]);
        });

        it('places nothing for an id no page has', async () => {
            await service.createRoot({ label: 'Tools', url: '/tools', servesLandingPage: false });

            expect(await service.placeUnderRoot('/tools', 'ghost')).toBeNull();
            expect(mockDatabase.getCollectionData('module_pages_structure_roots')[0].pageIds).toEqual([]);
        });

        it('places nothing in a root that already holds the most pages a root may', async () => {
            const full = Array.from({ length: 200 }, (_unused, index) => `p${index}`);
            full.forEach((id) => addPage(makePage(id, `/p/${id}`, id)));
            addPage(makePage('new', '/p/new', 'New'), false);
            const root = await service.createRoot({ label: 'Articles', url: '/articles' });
            await service.setRootPages(root.id, full);

            expect(await service.placeUnderRoot('/articles', 'new')).toBeNull();
            expect(mockDatabase.getCollectionData('module_pages_structure_roots')[0].pageIds).toHaveLength(200);
        });
    });

    describe('listRootSteps', () => {
        it('lists each root name and address in display order, without reading any page', async () => {
            addPage(makePage('a', '/p/a', 'A'));
            const later = await service.createRoot({ label: 'Later', url: '/later', order: 50 });
            await service.createRoot({ label: 'Sooner', url: '/sooner', order: 5 });
            await service.setRootPages(later.id, ['a']);
            const getPageById = vi.spyOn(pagesById, 'get');

            expect(await service.listRootSteps()).toEqual([
                { label: 'Sooner', url: '/sooner' },
                { label: 'Later', url: '/later' }
            ]);
            expect(getPageById).not.toHaveBeenCalled();
        });
    });

    describe('listRoots', () => {
        it('lists roots in order with each page marked served, hidden, or deleted', async () => {
            addPage(makePage('live', '/p/live', 'Live'));
            addPage(makePage('draft', '/p/draft', 'Draft'), false);
            addPage(makePage('gone', '/p/gone', 'Gone', '2026-01-01T00:00:00.000Z', true), false);
            const later = await service.createRoot({ label: 'Later', url: '/later', order: 50 });
            const sooner = await service.createRoot({ label: 'Sooner', url: '/sooner', order: 5 });
            await service.setRootPages(later.id, ['live', 'draft', 'gone']);

            const roots = await service.listRoots();

            expect(roots.map((root) => root.id)).toEqual([sooner.id, later.id]);
            expect(roots[1].pages).toEqual([
                { id: 'live', title: 'Live', slug: '/p/live', status: 'served' },
                { id: 'draft', title: 'Draft', slug: '/p/draft', status: 'hidden' },
                { id: 'gone', title: 'Gone', slug: '/p/gone', status: 'deleted' }
            ]);
        });

        it('leaves out a placed page that can no longer be read, and says so in the log', async () => {
            addPage(makePage('a', '/p/a', 'A'));
            const root = await service.createRoot({ label: 'Articles', url: '/articles' });
            await service.setRootPages(root.id, ['a']);
            pagesById.delete('a');

            expect((await service.listRoots())[0].pages).toEqual([]);
            expect(mockLogger.warn).toHaveBeenCalled();
        });
    });

    describe('getTrail', () => {
        /** The address `/p/guide` has nothing to do with `/articles`; the placement alone decides. */
        it('gives the root a page is placed under, whatever the page address is', async () => {
            addPage(makePage('guide', '/p/guide', 'Guide'));
            const root = await service.createRoot({ label: 'Articles', url: '/articles' });
            await service.setRootPages(root.id, ['guide']);

            expect(await service.getTrail('guide')).toEqual([{ label: 'Articles', url: '/articles' }]);
        });

        it('gives no steps for a page placed nowhere, even when its address is under a root address', async () => {
            await service.createRoot({ label: 'Articles', url: '/articles' });
            expect(await service.getTrail('unplaced')).toEqual([]);
        });

        it('gives no steps for a page with no content id', async () => {
            expect(await service.getTrail(undefined)).toEqual([]);
        });
    });

    describe('getLanding', () => {
        it('lists the served pages of a root in the order set, with each page own title and description', async () => {
            addPage(makePage('a', '/p/a', 'Alpha', '2026-03-01T00:00:00.000Z'));
            addPage(makePage('b', '/articles/b', 'Beta', '2026-04-01T00:00:00.000Z'));
            addPage(makePage('draft', '/p/draft', 'Draft'), false);
            const root = await service.createRoot({ label: 'Articles', url: '/articles', description: 'Guides.', seoTitle: 'TRON Guides | TronRelic' });
            await service.setRootPages(root.id, ['b', 'draft', 'a']);

            expect(await service.getLanding('/articles', 'en')).toEqual({
                label: 'Articles',
                url: '/articles',
                description: 'Guides.',
                seoTitle: 'TRON Guides | TronRelic',
                cards: [
                    { slug: '/articles/b', title: 'Beta', description: 'About Beta', updatedAt: '2026-04-01T00:00:00.000Z' },
                    { slug: '/p/a', title: 'Alpha', description: 'About Alpha', updatedAt: '2026-03-01T00:00:00.000Z' }
                ]
            });
        });

        it('serves nothing for a root that leaves its landing page to another component', async () => {
            addPage(makePage('a', '/tools/a', 'A'));
            const root = await service.createRoot({ label: 'Tools', url: '/tools', servesLandingPage: false });
            await service.setRootPages(root.id, ['a']);

            expect(await service.getLanding('/tools', 'en')).toBeNull();
        });

        /** An empty landing page would be an indexable page with no content. */
        it('serves nothing when no page under the root can be reached', async () => {
            addPage(makePage('draft', '/p/draft', 'Draft'), false);
            const root = await service.createRoot({ label: 'Articles', url: '/articles' });
            await service.setRootPages(root.id, ['draft']);

            expect(await service.getLanding('/articles', 'en')).toBeNull();
            expect(await service.getLanding('/nowhere', 'en')).toBeNull();
        });

        /**
         * A translated landing page lists only pages translated into that
         * language, because a card for any other page would link to an
         * address that answers 404.
         */
        it('lists only the pages translated into the requested language, with the translated text', async () => {
            addPage(makePage('a', '/p/a', 'Alpha'));
            addPage(makePage('b', '/p/b', 'Beta'));
            translations.set('ru:/p/b', {
                title: 'Бета',
                slug: '/p/b',
                description: 'О Бете',
                createdAt: new Date('2026-05-01T00:00:00.000Z'),
                updatedAt: new Date('2026-05-02T00:00:00.000Z')
            });
            const root = await service.createRoot({ label: 'Articles', url: '/articles' });
            await service.setRootPages(root.id, ['a', 'b']);

            const landing = await service.getLanding('/articles', 'ru');

            expect(landing?.cards).toEqual([
                { slug: '/p/b', title: 'Бета', description: 'О Бете', updatedAt: '2026-05-02T00:00:00.000Z' }
            ]);
            expect(await service.getLanding('/articles', 'vi')).toBeNull();
        });

        it('serves nothing for a language code that is not one', async () => {
            addPage(makePage('a', '/p/a', 'Alpha'));
            const root = await service.createRoot({ label: 'Articles', url: '/articles' });
            await service.setRootPages(root.id, ['a']);

            expect(await service.getLanding('/articles', '../en')).toBeNull();
        });
    });

    describe('listLandingAddresses', () => {
        it('lists each served landing page with the time its newest card changed', async () => {
            addPage(makePage('a', '/p/a', 'Alpha', '2026-03-01T00:00:00.000Z'));
            addPage(makePage('b', '/p/b', 'Beta', '2026-06-01T00:00:00.000Z'));
            addPage(makePage('t', '/tools/t', 'Tool'));
            const articles = await service.createRoot({ label: 'Articles', url: '/articles' });
            const tools = await service.createRoot({ label: 'Tools', url: '/tools', servesLandingPage: false });
            await service.createRoot({ label: 'Empty', url: '/empty' });
            await service.setRootPages(articles.id, ['a', 'b']);
            await service.setRootPages(tools.id, ['t']);

            expect(await service.listLandingAddresses()).toEqual([
                { url: '/articles', updatedAt: '2026-06-01T00:00:00.000Z' }
            ]);
        });
    });

    describe('ensureIndexes', () => {
        it('creates the unique indexes on root id and address', async () => {
            const createIndex = vi.spyOn(mockDatabase, 'createIndex');
            await service.ensureIndexes();
            expect(createIndex).toHaveBeenCalledWith('module_pages_structure_roots', { rootId: 1 }, { unique: true });
            expect(createIndex).toHaveBeenCalledWith('module_pages_structure_roots', { url: 1 }, { unique: true });
        });
    });
});
