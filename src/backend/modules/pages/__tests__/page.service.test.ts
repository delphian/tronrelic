/// <reference types="vitest" />

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { PageService } from '../services/page.service.js';
import { PageInputError } from '../services/PageInputError.js';
import type { IPagePlacement } from '../services/page-trails.js';
import type { ICacheService, IContentActor, ICurationService } from '@/types';
import { ObjectId } from 'mongodb';
import { createMockDatabaseService } from '../../../tests/vitest/mocks/database-service.js';
import { createMockServiceRegistry } from '../../../tests/vitest/mocks/service-registry.js';
import { createTestMarkdownRenderer } from '../../../tests/vitest/mocks/markdown-renderer.js';
import { ContentService } from '../../../services/content-service.js';
import { HookRegistry } from '../../../hooks/hook-registry.js';

class MockCacheService implements ICacheService {
    private cache = new Map<string, { value: any; ttl?: number }>();
    async get<T = any>(key: string): Promise<T | null> {
        const entry = this.cache.get(key);
        return entry ? (entry.value as T) : null;
    }
    async set<T = any>(key: string, value: T, ttl?: number): Promise<void> {
        this.cache.set(key, { value, ttl });
    }
    async del(key: string): Promise<number> {
        return this.cache.delete(key) ? 1 : 0;
    }
    async invalidate(_pattern: string): Promise<void> {}
    async keys(pattern: string): Promise<string[]> {
        const regex = new RegExp(pattern.replace(/\*/g, '.*'));
        return [...this.cache.keys()].filter(k => regex.test(k));
    }
    clear(): void { this.cache.clear(); }
}

const mockLogger: any = {
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {},
    fatal: () => {},
    child: () => mockLogger
};

/** A signed-in admin: a curator whose page writes are approved at once. */
const curator: IContentActor = { id: 'user-admin', kind: 'user', isCurator: true };

/** The shared service token: not a curator, so reviewed changes are held. */
const serviceToken: IContentActor = { id: 'system:service-token', kind: 'system', isCurator: false };

function makePageMarkdown(opts: { title: string; slug?: string; published?: boolean; body?: string }) {
    const lines = ['---', `title: "${opts.title}"`];
    if (opts.slug) lines.push(`slug: "${opts.slug}"`);
    if (opts.published) lines.push('published: true');
    lines.push('---', '', `# ${opts.title}`, '', opts.body ?? 'Body.');
    return lines.join('\n');
}

describe('PageService', () => {
    let mockDatabase: ReturnType<typeof createMockDatabaseService>;
    let mockCache: MockCacheService;
    let service: PageService;
    let curation: { registerType: ReturnType<typeof vi.fn>; unregisterType: ReturnType<typeof vi.fn>; hold: ReturnType<typeof vi.fn>; approve: ReturnType<typeof vi.fn> };
    /** Stands in for the page structure: by default no page has a place and none is given one. */
    let placement: {
        resolve: ReturnType<typeof vi.fn<IPagePlacement['resolve']>>;
        place: ReturnType<typeof vi.fn<IPagePlacement['place']>>;
    };

    beforeEach(() => {
        PageService.resetForTests();
        ContentService.resetForTests();
        mockDatabase = createMockDatabaseService();
        mockCache = new MockCacheService();
        placement = {
            resolve: vi.fn<IPagePlacement['resolve']>(async () => []),
            place: vi.fn<IPagePlacement['place']>(async () => null)
        };
        curation = {
            registerType: vi.fn(),
            unregisterType: vi.fn(),
            hold: vi.fn(async () => ({ id: `item-${Math.random()}`, status: 'pending' })),
            approve: vi.fn(async () => null)
        };

        ContentService.setDependencies(
            mockDatabase,
            new HookRegistry(mockLogger),
            createMockServiceRegistry({ curation: curation as unknown as ICurationService }),
            mockLogger
        );
        const contentService = ContentService.getInstance();
        // The two `undefined` arguments take the defaults: no localization
        // snapshot to refresh, and every page servable.
        PageService.setDependencies(
            mockDatabase,
            mockCache,
            contentService,
            createTestMarkdownRenderer(),
            mockLogger,
            undefined,
            undefined,
            placement
        );
        service = PageService.getInstance();
        contentService.registerType(service.getContentType(), 'pages');
    });

    describe('createPage', () => {
        it('parses frontmatter, issues a content id, and approves a curator\'s page', async () => {
            const page = await service.createPage(
                makePageMarkdown({ title: 'Hello World', slug: '/hello', published: true }),
                curator
            );

            expect(page.title).toBe('Hello World');
            expect(page.slug).toBe('/hello');
            expect(page.published).toBe(true);
            expect(page.contentId).toMatch(/^[0-9a-f-]{36}$/);
            expect(page.curation).toBe('approved');
            expect(page.hasApprovedVersion).toBe(true);
        });

        it('holds a page created with the service token for review', async () => {
            const page = await service.createPage(makePageMarkdown({ title: 'Held', slug: '/held', published: true }), serviceToken);

            expect(page.curation).toBe('pending');
            expect(curation.hold).toHaveBeenCalledWith(expect.objectContaining({ typeId: 'core:page', ref: { id: page.contentId, holdId: expect.any(String) } }));
            expect(await service.getPublicPageBySlug('/held')).toBeNull();
        });

        it('generates a slug from title when frontmatter omits it', async () => {
            const page = await service.createPage(makePageMarkdown({ title: 'Some Title' }), curator);
            expect(page.slug).toBe('/some-title');
        });

        it('throws when title is missing', async () => {
            await expect(service.createPage('---\nslug: "/x"\n---\n# X', curator)).rejects.toThrow(/title/i);
        });

        it('throws when the slug is already in use', async () => {
            await service.createPage(makePageMarkdown({ title: 'A', slug: '/dup' }), curator);
            await expect(
                service.createPage(makePageMarkdown({ title: 'B', slug: '/dup' }), curator)
            ).rejects.toThrow(/already exists/);
        });

        it('reports a racing duplicate refused by the unique slug index as a plain slug conflict', async () => {
            // Two saves of one slug can both pass the slug check; the unique
            // index from migration 009 then refuses the second write. The
            // editor should see the same message the check gives, not E11000.
            const duplicate = Object.assign(new Error('E11000 duplicate key error collection: tronrelic.pages index: slug_1'), {
                code: 11000,
                keyPattern: { slug: 1 }
            });
            mockDatabase.injectError('pages', 'insertOne', duplicate);
            await expect(
                service.createPage(makePageMarkdown({ title: 'Race', slug: '/race' }), curator)
            ).rejects.toThrow('A page with slug "/race" already exists');
        });

        it('passes any other write failure through unchanged', async () => {
            mockDatabase.injectError('pages', 'insertOne', new Error('connection lost'));
            await expect(
                service.createPage(makePageMarkdown({ title: 'Down', slug: '/down' }), curator)
            ).rejects.toThrow('connection lost');
        });

        it('throws when the slug matches a blacklist pattern', async () => {
            await expect(
                service.createPage(makePageMarkdown({ title: 'X', slug: '/api/foo' }), curator)
            ).rejects.toThrow(/blacklisted/);
        });
    });

    describe('findPageHoldingSlug', () => {
        it('returns null for a free address', async () => {
            expect(await service.findPageHoldingSlug('/free')).toBeNull();
        });

        it('finds a page held for review as the slug owner', async () => {
            const created = await service.createPage(makePageMarkdown({ title: 'Held', slug: '/held', published: true }), serviceToken);

            const holder = await service.findPageHoldingSlug('/held');

            expect(holder).toMatchObject({ holds: 'slug', page: { contentId: created.contentId, curation: 'pending' } });
        });

        /** A deleted page still blocks a new page at its address, so the lookup must report it. */
        it('finds a soft-deleted page', async () => {
            const created = await service.createPage(makePageMarkdown({ title: 'Gone', slug: '/gone', published: true }), curator);
            await service.deletePage(created.contentId!, curator);

            const holder = await service.findPageHoldingSlug('/gone');

            expect(holder?.page.deletedAt).toBeDefined();
        });

        it('reports an address in another page\'s redirect history as a redirect', async () => {
            const created = await service.createPage(makePageMarkdown({ title: 'Moved', slug: '/before', published: true }), curator);
            await service.updatePage(created.contentId!, makePageMarkdown({ title: 'Moved', slug: '/after', published: true }), curator);

            const holder = await service.findPageHoldingSlug('/before');

            expect(holder).toMatchObject({ holds: 'redirect', page: { slug: '/after' } });
        });
    });

    describe('updatePage', () => {
        it('preserves the previous slug in oldSlugs when slug changes', async () => {
            const created = await service.createPage(makePageMarkdown({ title: 'A', slug: '/a' }), curator);
            const updated = await service.updatePage(
                created.contentId!,
                makePageMarkdown({ title: 'A', slug: '/a-new' }),
                curator
            );
            expect(updated.slug).toBe('/a-new');
            expect(updated.oldSlugs).toContain('/a');
        });

        it('lets a page move back to its live slug after a held rename is rejected', async () => {
            const created = await service.createPage(makePageMarkdown({ title: 'A', slug: '/a', published: true }), curator);
            await service.updatePage(created.contentId!, makePageMarkdown({ title: 'A', slug: '/b', published: true }), serviceToken);
            const [{ ref }] = curation.hold.mock.calls.at(-1)!;
            await ContentService.getInstance().applyDecision('core:page', ref, 'rejected');

            const reverted = await service.updatePage(
                created.contentId!,
                makePageMarkdown({ title: 'A', slug: '/a', published: true }),
                serviceToken
            );

            expect(reverted.slug).toBe('/a');
            expect(reverted.oldSlugs).not.toContain('/a');
        });

        it('rejects an unknown content id with the not-found code', async () => {
            await expect(
                service.updatePage(new ObjectId().toHexString(), makePageMarkdown({ title: 'X' }), curator)
            ).rejects.toMatchObject({ code: 'not-found' });
        });

        it('keeps serving the approved page while a service-token edit waits for review', async () => {
            const created = await service.createPage(
                makePageMarkdown({ title: 'Live', slug: '/live', published: true, body: 'Approved body.' }),
                curator
            );

            const updated = await service.updatePage(
                created.contentId!,
                makePageMarkdown({ title: 'Live', slug: '/live', published: true, body: 'Proposed body.' }),
                serviceToken
            );

            expect(updated.curation).toBe('pending');
            const render = await service.renderPublicPageBySlug('/live');
            expect(render?.html).toContain('Approved body.');
            expect(render?.html).not.toContain('Proposed body.');
        });
    });

    describe('proposeEdit', () => {
        it('holds the edit for review while visitors keep the approved page', async () => {
            const created = await service.createPage(
                makePageMarkdown({ title: 'Guide', slug: '/guide', published: true, body: 'Approved body.' }),
                curator
            );

            const result = await service.proposeEdit(created.contentId!, {
                title: 'Guide, Corrected',
                body: '# Guide\n\nProposed body.',
                source: 'ai-tool:pages-propose-edit'
            });

            expect(result).toMatchObject({ pageId: created.contentId, slug: '/guide', pendingReview: true });
            expect(curation.hold).toHaveBeenCalledWith(expect.objectContaining({ typeId: 'core:page', source: 'system:ai-tool:pages-propose-edit' }));
            const render = await service.renderPublicPageBySlug('/guide');
            expect(render?.html).toContain('Approved body.');
            expect(render?.html).not.toContain('Proposed body.');

            const working = await service.getPageById(created.contentId!);
            expect(working).toMatchObject({ title: 'Guide, Corrected', slug: '/guide', published: true });
        });

        it('keeps the address of a page whose slug comes from its title', async () => {
            const created = await service.createPage(makePageMarkdown({ title: 'Energy Basics', published: true }), curator);
            expect(created.slug).toBe('/energy-basics');

            await service.proposeEdit(created.contentId!, { title: 'Energy Rental Basics' });

            expect((await service.getPageById(created.contentId!))?.slug).toBe('/energy-basics');
        });

        it('refuses an empty edit, a body carrying frontmatter, and an unsafe image URL', async () => {
            const created = await service.createPage(makePageMarkdown({ title: 'Stable', slug: '/stable', published: true }), curator);
            const id = created.contentId!;

            await expect(service.proposeEdit(id, {})).rejects.toBeInstanceOf(PageInputError);
            await expect(service.proposeEdit(id, { body: '---\nslug: "/moved"\npublished: false\n---\n# Moved' })).rejects.toBeInstanceOf(PageInputError);
            await expect(service.proposeEdit(id, { ogImage: 'javascript:alert(1)' })).rejects.toBeInstanceOf(PageInputError);
            await expect(service.proposeEdit(id, { ogImage: '//evil.example/x.png' })).rejects.toBeInstanceOf(PageInputError);
            expect(curation.hold).not.toHaveBeenCalled();
        });

        it('refuses to replace a body holding HTML comments the read tools do not show', async () => {
            const created = await service.createPage(
                makePageMarkdown({ title: 'Noted', slug: '/noted', published: true, body: 'Text.\n\n<!-- editor note -->' }),
                curator
            );

            await expect(service.proposeEdit(created.contentId!, { body: '# Noted\n\nNew text.' })).rejects.toBeInstanceOf(PageInputError);
            await expect(service.proposeEdit(created.contentId!, { description: 'Still editable.' })).resolves.toMatchObject({ pendingReview: true });
        });

        it('rejects an unknown page with the not-found code', async () => {
            await expect(
                service.proposeEdit('3f2b8c1e-9d4a-4e7b-8a1c-5d6e7f809a1b', { title: 'Nobody' })
            ).rejects.toMatchObject({ code: 'not-found' });
        });
    });

    describe('proposePage', () => {
        it('creates a published page held for review and serves nothing until it is approved', async () => {
            const result = await service.proposePage({
                title: 'Connect an AI Assistant',
                slug: '/Developers/MCP ',
                body: '## Server\n\nProposed body.',
                description: 'How to connect an AI client.',
                keywords: ['mcp', 'mcp'],
                source: 'ai-tool:pages-propose-page'
            });

            expect(result).toMatchObject({ slug: '/developers/mcp', pendingReview: true });
            expect(result.pageId).toMatch(/^[0-9a-f-]{36}$/);
            expect(curation.hold).toHaveBeenCalledWith(expect.objectContaining({ typeId: 'core:page', source: 'system:ai-tool:pages-propose-page' }));
            expect(await service.getPublicPageBySlug('/developers/mcp')).toBeNull();

            const working = await service.getPageById(result.pageId);
            expect(working).toMatchObject({ title: 'Connect an AI Assistant', published: true, keywords: ['mcp'], description: 'How to connect an AI client.' });

            const [{ ref }] = curation.hold.mock.calls.at(-1)!;
            await ContentService.getInstance().applyDecision('core:page', ref, 'approved');
            const render = await service.renderPublicPageBySlug('/developers/mcp');
            expect(render?.html).toContain('Proposed body.');
        });

        it('derives the slug from the title when none is sent', async () => {
            const result = await service.proposePage({ title: 'Energy Glossary', body: 'Text.', description: 'Terms.' });

            expect(result.slug).toBe('/energy-glossary');
        });

        it('refuses a missing description, a body carrying frontmatter, and a slug that normalizes to nothing', async () => {
            await expect(service.proposePage({ title: 'A', body: 'Text.', description: ' ' })).rejects.toBeInstanceOf(PageInputError);
            await expect(service.proposePage({ title: 'A', body: '---\npublished: false\n---\nText', description: 'D' })).rejects.toBeInstanceOf(PageInputError);
            await expect(service.proposePage({ title: 'A', slug: '/!!!', body: 'Text.', description: 'D' })).rejects.toBeInstanceOf(PageInputError);
            expect(curation.hold).not.toHaveBeenCalled();
        });

        it('refuses a taken or blacklisted slug as input the caller can fix', async () => {
            await service.createPage(makePageMarkdown({ title: 'Taken', slug: '/taken', published: true }), curator);

            await expect(service.proposePage({ title: 'B', slug: '/taken', body: 'Text.', description: 'D' }))
                .rejects.toThrow(new PageInputError('A page with slug "/taken" already exists'));
            await expect(service.proposePage({ title: 'C', slug: '/api/x', body: 'Text.', description: 'D' }))
                .rejects.toBeInstanceOf(PageInputError);
        });

        /**
         * A tool page created from a Bootstrap tab names the Tools root, so
         * it has its breadcrumb step without an admin placing it by hand.
         */
        it('places the new page under the root it names and reports that root', async () => {
            placement.place.mockResolvedValue({ label: 'Tools', url: '/tools' });

            const result = await service.proposePage({
                title: 'Stake Calculator',
                slug: '/tools/stake-calculator',
                body: 'Text.',
                description: 'D',
                rootUrl: ' /tools '
            });

            expect(placement.place).toHaveBeenCalledWith('/tools', result.pageId);
            expect(result.placedUnder).toEqual({ label: 'Tools', url: '/tools' });
            expect(result.pendingReview).toBe(true);
        });

        it('places nothing when the proposal names no root, or an empty one', async () => {
            const plain = await service.proposePage({ title: 'A', body: 'Text.', description: 'D' });
            const empty = await service.proposePage({ title: 'B', body: 'Text.', description: 'D', rootUrl: '  ' });

            expect(placement.place).not.toHaveBeenCalled();
            expect(plain.placedUnder).toBeNull();
            expect(empty.placedUnder).toBeNull();
        });

        /**
         * A component names its root without knowing whether an admin kept
         * it. The page is still created and held; it is only left unplaced.
         */
        it('still creates the page when no root has the address it names', async () => {
            const result = await service.proposePage({ title: 'A', body: 'Text.', description: 'D', rootUrl: '/gone' });

            expect(placement.place).toHaveBeenCalledWith('/gone', result.pageId);
            expect(result).toMatchObject({ pendingReview: true, placedUnder: null });
            expect(await service.getPageById(result.pageId)).toMatchObject({ title: 'A' });
        });

        it('refuses a root address that is not text or is too long, before anything is created', async () => {
            await expect(service.proposePage({ title: 'A', body: 'Text.', description: 'D', rootUrl: 7 as unknown as string }))
                .rejects.toBeInstanceOf(PageInputError);
            await expect(service.proposePage({ title: 'A', body: 'Text.', description: 'D', rootUrl: `/${'a'.repeat(120)}` }))
                .rejects.toBeInstanceOf(PageInputError);

            expect(curation.hold).not.toHaveBeenCalled();
            expect(placement.place).not.toHaveBeenCalled();
        });
    });

    describe('curation queue descriptor', () => {
        /**
         * Approving a page also puts it in its root's trail and on that
         * root's landing page, and an automated caller can propose a page
         * already placed. The curator has to see the root to know what the
         * approval publishes.
         */
        it('names the root a held page is placed under', async () => {
            const result = await service.proposePage({ title: 'Guide', slug: '/p/guide', body: 'Text.', description: 'D' });
            placement.resolve.mockResolvedValue([{ label: 'Articles', url: '/articles' }]);

            const descriptor = await service.getContentType().describe({ id: result.pageId });

            expect(placement.resolve).toHaveBeenCalledWith(result.pageId);
            expect(descriptor.details).toContainEqual({ label: 'Placed under', value: 'Articles (/articles)' });
        });

        it('leaves the root out for a page placed nowhere', async () => {
            const result = await service.proposePage({ title: 'Guide', slug: '/p/guide', body: 'Text.', description: 'D' });

            const descriptor = await service.getContentType().describe({ id: result.pageId });

            expect(descriptor.details?.map((detail) => detail.label)).not.toContain('Placed under');
        });
    });

    describe('public reads', () => {
        it('finds a published page by current slug', async () => {
            await service.createPage(makePageMarkdown({ title: 'A', slug: '/find-me', published: true }), curator);
            const found = await service.getPublicPageBySlug('/find-me');
            expect(found?.slug).toBe('/find-me');
        });

        it('does not serve an unpublished page', async () => {
            await service.createPage(makePageMarkdown({ title: 'A', slug: '/draft' }), curator);
            expect(await service.getPublicPageBySlug('/draft')).toBeNull();
        });

        it('finds a page by old slug after a rename', async () => {
            const created = await service.createPage(makePageMarkdown({ title: 'A', slug: '/old', published: true }), curator);
            await service.updatePage(created.contentId!, makePageMarkdown({ title: 'A', slug: '/new', published: true }), curator);
            const redirect = await service.findPublicPageByOldSlug('/old');
            expect(redirect?.slug).toBe('/new');
        });

        it('serves a page the migration has not adopted yet by its own published flag', async () => {
            await mockDatabase.getCollection('pages').insertOne({
                _id: new ObjectId(),
                title: 'Legacy',
                slug: '/legacy',
                oldSlugs: [],
                content: makePageMarkdown({ title: 'Legacy', slug: '/legacy', published: true }),
                description: '',
                keywords: [],
                published: true,
                ogImage: null,
                authorId: null,
                createdAt: new Date(),
                updatedAt: new Date()
            });

            const found = await service.getPublicPageBySlug('/legacy');
            expect(found?.title).toBe('Legacy');
            expect(found?.contentId).toBeUndefined();
        });
    });

    describe('listPages / getPageStats', () => {
        it('returns aggregate counts including review and deletion', async () => {
            await service.createPage(makePageMarkdown({ title: 'P1', slug: '/p1', published: true }), curator);
            await service.createPage(makePageMarkdown({ title: 'P2', slug: '/p2' }), curator);
            await service.createPage(makePageMarkdown({ title: 'P3', slug: '/p3' }), serviceToken);
            const gone = await service.createPage(makePageMarkdown({ title: 'P4', slug: '/p4' }), curator);
            await service.deletePage(gone.contentId!, curator);

            const stats = await service.getPageStats();
            expect(stats.total).toBe(3);
            expect(stats.published).toBe(1);
            expect(stats.drafts).toBe(2);
            expect(stats.pendingReview).toBe(1);
            expect(stats.deleted).toBe(1);
        });

        it('decorates listed pages with review state', async () => {
            await service.createPage(makePageMarkdown({ title: 'Held', slug: '/held' }), serviceToken);
            const { pages, total } = await service.listPages({ curation: 'pending' });
            expect(pages).toHaveLength(1);
            expect(total).toBe(1);
            expect(pages[0].curation).toBe('pending');
        });

        it('returns one page at a time with the total across every page', async () => {
            for (const n of [1, 2, 3]) {
                await service.createPage(makePageMarkdown({ title: `P${n}`, slug: `/p${n}` }), curator);
            }

            const first = await service.listPages({ limit: 2, skip: 0 });
            const second = await service.listPages({ limit: 2, skip: 2 });

            expect(first.pages).toHaveLength(2);
            expect(second.pages).toHaveLength(1);
            expect([first.total, second.total]).toEqual([3, 3]);
            const listed = [...first.pages, ...second.pages].map((page) => page.slug).sort();
            expect(listed).toEqual(['/p1', '/p2', '/p3']);
        });

        it('bounds a page size a caller did not validate', async () => {
            await service.createPage(makePageMarkdown({ title: 'P1', slug: '/p1' }), curator);

            const { pages, total } = await service.listPages({ limit: Number.NaN, skip: -5 });

            expect(pages).toHaveLength(1);
            expect(total).toBe(1);
        });
    });

    describe('deletePage / restorePage', () => {
        it('soft-deletes: hidden publicly, kept for admins, slug still reserved', async () => {
            const created = await service.createPage(makePageMarkdown({ title: 'X', slug: '/x', published: true }), curator);

            await service.deletePage(created.contentId!, curator);

            expect(await service.getPublicPageBySlug('/x')).toBeNull();
            expect((await service.getPageById(created.contentId!))?.deletedAt).toBeDefined();
            await expect(
                service.createPage(makePageMarkdown({ title: 'Y', slug: '/x' }), curator)
            ).rejects.toThrow(/already exists/);
        });

        it('restores a deleted page', async () => {
            const created = await service.createPage(makePageMarkdown({ title: 'X', slug: '/x', published: true }), curator);
            await service.deletePage(created.contentId!, curator);

            const restored = await service.restorePage(created.contentId!, curator);

            expect(restored.deletedAt).toBeUndefined();
            expect(await service.getPublicPageBySlug('/x')).not.toBeNull();
        });
    });

    describe('listSitemapPages', () => {
        it('lists only pages a visitor can reach', async () => {
            await service.createPage(makePageMarkdown({ title: 'Live', slug: '/live', published: true }), curator);
            await service.createPage(makePageMarkdown({ title: 'Held', slug: '/held', published: true }), serviceToken);
            const gone = await service.createPage(makePageMarkdown({ title: 'Gone', slug: '/gone', published: true }), curator);
            await service.deletePage(gone.contentId!, curator);

            const entries = await service.listSitemapPages();
            expect(entries.map((entry) => entry.slug)).toEqual(['/live']);
        });
    });

    describe('listPublicPages', () => {
        it('lists only published, visible pages, with the frontmatter stripped from the body', async () => {
            await service.createPage(makePageMarkdown({ title: 'Live', slug: '/live', published: true, body: 'Live body.' }), curator);
            await service.createPage(makePageMarkdown({ title: 'Draft', slug: '/draft' }), curator);
            await service.createPage(makePageMarkdown({ title: 'Held', slug: '/held', published: true }), serviceToken);
            const gone = await service.createPage(makePageMarkdown({ title: 'Gone', slug: '/gone', published: true }), curator);
            await service.deletePage(gone.contentId!, curator);

            const result = await service.listPublicPages();

            expect(result.total).toBe(1);
            expect(result.pages.map((page) => page.slug)).toEqual(['/live']);
            expect(result.pages[0].id).toMatch(/^[0-9a-f-]{36}$/);
            expect(result.pages[0].body).toContain('Live body.');
            expect(result.pages[0].body).not.toContain('published: true');
        });

        it('searches the served version only, not an edit waiting for review', async () => {
            const created = await service.createPage(
                makePageMarkdown({ title: 'Live', slug: '/live', published: true, body: 'Approved text.' }),
                curator
            );
            await service.updatePage(
                created.contentId!,
                makePageMarkdown({ title: 'Live', slug: '/live', published: true, body: 'Proposed secret.' }),
                serviceToken
            );

            expect((await service.listPublicPages({ search: 'APPROVED' })).total).toBe(1);
            expect((await service.listPublicPages({ search: 'secret' })).total).toBe(0);
        });

        it('treats search text literally and does not match frontmatter lines', async () => {
            await service.createPage(makePageMarkdown({ title: 'Live', slug: '/live', published: true }), curator);

            expect((await service.listPublicPages({ search: '.*' })).total).toBe(0);
            expect((await service.listPublicPages({ search: 'published' })).total).toBe(0);
        });

        it('pages through results and reports the total before paging', async () => {
            for (const name of ['a', 'b', 'c']) {
                await service.createPage(makePageMarkdown({ title: name, slug: `/${name}`, published: true }), curator);
            }

            const first = await service.listPublicPages({ limit: 2 });
            const second = await service.listPublicPages({ limit: 2, skip: 2 });

            expect(first.total).toBe(3);
            expect(first.pages).toHaveLength(2);
            expect(second.pages).toHaveLength(1);
            expect(new Set([...first.pages, ...second.pages].map((page) => page.slug)).size).toBe(3);
        });
    });

    describe('getPublicPages', () => {
        it('reads pages by content id, current slug, and old slug, in the order asked', async () => {
            const byId = await service.createPage(makePageMarkdown({ title: 'By id', slug: '/by-id', published: true }), curator);
            await service.createPage(makePageMarkdown({ title: 'By slug', slug: '/by-slug', published: true }), curator);
            const renamed = await service.createPage(makePageMarkdown({ title: 'Renamed', slug: '/old', published: true }), curator);
            await service.updatePage(renamed.contentId!, makePageMarkdown({ title: 'Renamed', slug: '/new', published: true }), curator);

            const pages = await service.getPublicPages(['/old', byId.contentId!, '/by-slug']);

            expect(pages.map((page) => page?.slug)).toEqual(['/new', '/by-id', '/by-slug']);
        });

        it('returns null for drafts, deleted pages, held-only pages, and unknown identifiers', async () => {
            const draft = await service.createPage(makePageMarkdown({ title: 'Draft', slug: '/draft' }), curator);
            const held = await service.createPage(makePageMarkdown({ title: 'Held', slug: '/held', published: true }), serviceToken);
            const gone = await service.createPage(makePageMarkdown({ title: 'Gone', slug: '/gone', published: true }), curator);
            await service.deletePage(gone.contentId!, curator);

            const pages = await service.getPublicPages([
                draft.contentId!,
                held.contentId!,
                '/gone',
                '/missing',
                '00000000-0000-4000-8000-000000000000'
            ]);

            expect(pages).toEqual([null, null, null, null, null]);
        });

        it('removes HTML comments the rendered page hides from the returned body', async () => {
            await service.createPage(
                makePageMarkdown({ title: 'Live', slug: '/live', published: true, body: 'Shown.\n\n<!-- private note -->' }),
                curator
            );

            const [page] = await service.getPublicPages(['/live']);

            expect(page?.body).toContain('Shown.');
            expect(page?.body).not.toContain('private note');
        });

        it('serves the approved version while an edit waits for review', async () => {
            const created = await service.createPage(
                makePageMarkdown({ title: 'Live', slug: '/live', published: true, body: 'Approved body.' }),
                curator
            );
            await service.updatePage(
                created.contentId!,
                makePageMarkdown({ title: 'Live', slug: '/live', published: true, body: 'Proposed body.' }),
                serviceToken
            );

            const [page] = await service.getPublicPages([created.contentId!]);

            expect(page?.body).toContain('Approved body.');
            expect(page?.body).not.toContain('Proposed body.');
        });
    });

    describe('settings', () => {
        it('seeds defaults and exposes only page-level fields', async () => {
            const settings = await service.getSettings();
            expect(Array.isArray(settings.blacklistedRoutes)).toBe(true);
            expect(settings.blacklistedRoutes.length).toBeGreaterThan(0);
            // File policy fields are not part of IPageSettings anymore.
            expect((settings as any).maxFileSize).toBeUndefined();
            expect((settings as any).allowedFileExtensions).toBeUndefined();
        });

        it('persists blacklist updates', async () => {
            const updated = await service.updateSettings({ blacklistedRoutes: ['^/blocked/.*'] });
            expect(updated.blacklistedRoutes).toEqual(['^/blocked/.*']);
        });

        it('no longer carries translation AI settings, which belong to core', async () => {
            const settings = await service.getSettings();
            expect((settings as any).translationSystemPrompt).toBeUndefined();
            expect((settings as any).translationProviderId).toBeUndefined();
        });
    });

    describe('sanitizeSlug', () => {
        it('lowercases, hyphenates, and prefixes with /', () => {
            expect(service.sanitizeSlug('Hello World!')).toBe('/hello-world');
        });

        it('collapses repeated hyphens', () => {
            expect(service.sanitizeSlug('a---b')).toBe('/a-b');
        });
    });

    describe('isSlugBlacklisted', () => {
        it('matches blacklist patterns from settings', async () => {
            expect(await service.isSlugBlacklisted('/api/foo')).toBe(true);
            expect(await service.isSlugBlacklisted('/about')).toBe(false);
        });
    });

    /**
     * A page built around a disabled plugin's widget must be missing from
     * every public read, including a render already in the cache, and come
     * back when the plugin is enabled again.
     */
    describe('required embeds', () => {
        let widgetAvailable: boolean;

        beforeEach(() => {
            widgetAvailable = false;
            PageService.resetForTests();
            ContentService.resetForTests();
            ContentService.setDependencies(
                mockDatabase,
                new HookRegistry(mockLogger),
                createMockServiceRegistry({ curation: curation as unknown as ICurationService }),
                mockLogger
            );
            const contentService = ContentService.getInstance();
            PageService.setDependencies(
                mockDatabase,
                mockCache,
                contentService,
                createTestMarkdownRenderer(),
                mockLogger,
                () => undefined,
                // Stands in for the widgets lookup: a body naming the widget
                // is servable only while it is "registered".
                { isServable: (html: string) => widgetAvailable || !html.includes('Dashboard widget') }
            );
            service = PageService.getInstance();
            contentService.registerType(service.getContentType(), 'pages');
        });

        it('hides the page from every public read while its required widget is missing', async () => {
            const created = await service.createPage(
                makePageMarkdown({ title: 'Whales', slug: '/tools/whales', published: true, body: 'Dashboard widget' }),
                curator
            );

            expect(await service.getPublicPageBySlug('/tools/whales')).toBeNull();
            expect(await service.renderPublicPageBySlug('/tools/whales')).toBeNull();
            expect((await service.listSitemapPages()).map((page) => page.slug)).not.toContain('/tools/whales');
            expect((await service.listPublicPages()).total).toBe(0);
            expect(await service.getPublicPages([created.contentId!])).toEqual([null]);
        });

        it('withholds a cached render once the widget goes missing and serves it again when it returns', async () => {
            await service.createPage(
                makePageMarkdown({ title: 'Whales', slug: '/tools/whales', published: true, body: 'Dashboard widget' }),
                curator
            );
            widgetAvailable = true;
            expect(await service.renderPublicPageBySlug('/tools/whales')).not.toBeNull();

            widgetAvailable = false;
            expect(await service.renderPublicPageBySlug('/tools/whales')).toBeNull();

            widgetAvailable = true;
            expect((await service.renderPublicPageBySlug('/tools/whales'))?.html).toContain('Dashboard widget');
        });

        it('keeps serving a page that requires nothing', async () => {
            await service.createPage(makePageMarkdown({ title: 'About', slug: '/about', published: true }), curator);

            expect(await service.getPublicPageBySlug('/about')).not.toBeNull();
        });
    });
});
