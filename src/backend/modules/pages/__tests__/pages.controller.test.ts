/// <reference types="vitest" />

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { PagesController } from '../api/pages.controller.js';
import type { IPageService } from '@/types';
import type { Request, Response } from 'express';
import { ContentError } from '../../../services/content-error.js';

class MockPageService implements IPageService {
    createPage = vi.fn();
    updatePage = vi.fn();
    proposeEdit = vi.fn();
    proposePage = vi.fn();
    getPageById = vi.fn();
    findPageHoldingSlug = vi.fn();
    getPublicPageBySlug = vi.fn();
    findPublicPageByOldSlug = vi.fn();
    listPages = vi.fn();
    deletePage = vi.fn();
    restorePage = vi.fn();
    getPageStats = vi.fn();
    listSitemapPages = vi.fn();
    listPublicPages = vi.fn();
    getPublicPages = vi.fn();
    renderPageHtml = vi.fn();
    invalidatePageCache = vi.fn();
    previewMarkdown = vi.fn();
    renderPublicPageBySlug = vi.fn();
    getSettings = vi.fn();
    updateSettings = vi.fn();
    sanitizeSlug = vi.fn();
    isSlugBlacklisted = vi.fn();
}

const mockLogger = {
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
    child: vi.fn(() => mockLogger)
} as any;

function createMockRequest(overrides: Partial<Request> = {}): Request {
    return {
        params: {},
        query: {},
        body: {},
        ...overrides
    } as Request;
}

function createMockResponse(): Response {
    const res = {
        status: vi.fn().mockReturnThis(),
        json: vi.fn().mockReturnThis(),
        send: vi.fn().mockReturnThis(),
        redirect: vi.fn().mockReturnThis()
    };
    return res as unknown as Response;
}

describe('PagesController', () => {
    let controller: PagesController;
    let mockService: MockPageService;
    let mockEmbeds: { resolve: ReturnType<typeof vi.fn> };
    let mockTrails: { resolve: ReturnType<typeof vi.fn> };

    beforeEach(() => {
        vi.clearAllMocks();
        mockService = new MockPageService();
        mockEmbeds = { resolve: vi.fn().mockResolvedValue([]) };
        mockTrails = { resolve: vi.fn().mockResolvedValue([]) };
        controller = new PagesController(mockService as any, mockEmbeds as any, mockLogger, mockTrails as any);
    });

    describe('listPages', () => {
        it('returns one page of pages with their total and the stats', async () => {
            mockService.listPages.mockResolvedValue({ pages: [{ _id: '1' }], total: 26 });
            mockService.getPageStats.mockResolvedValue({ total: 1, published: 1, drafts: 0 });

            const req = createMockRequest();
            const res = createMockResponse();
            await controller.listPages(req, res);

            expect(res.json).toHaveBeenCalledWith({
                pages: [{ _id: '1' }],
                total: 26,
                stats: { total: 1, published: 1, drafts: 0 }
            });
        });

        it('passes paging and filters through, and drops a blank search', async () => {
            mockService.listPages.mockResolvedValue({ pages: [], total: 0 });
            mockService.getPageStats.mockResolvedValue({ total: 0, published: 0, drafts: 0 });

            await controller.listPages(createMockRequest({
                query: { limit: '25', skip: '50', published: 'false', curation: 'pending', search: '   ' }
            }), createMockResponse());

            expect(mockService.listPages).toHaveBeenCalledWith(expect.objectContaining({
                limit: 25,
                skip: 50,
                published: false,
                curation: 'pending',
                search: undefined,
                deleted: false
            }));
        });

        it('returns 500 when the service throws', async () => {
            mockService.listPages.mockRejectedValue(new Error('boom'));
            const res = createMockResponse();
            await controller.listPages(createMockRequest(), res);
            expect(res.status).toHaveBeenCalledWith(500);
        });
    });

    describe('getPage', () => {
        it('returns 404 when the page is missing', async () => {
            mockService.getPageById.mockResolvedValue(null);
            const res = createMockResponse();
            await controller.getPage(createMockRequest({ params: { id: 'x' } }), res);
            expect(res.status).toHaveBeenCalledWith(404);
        });

        it('returns the page when found', async () => {
            mockService.getPageById.mockResolvedValue({ _id: 'x', title: 'X' });
            const res = createMockResponse();
            await controller.getPage(createMockRequest({ params: { id: 'x' } }), res);
            expect(res.json).toHaveBeenCalledWith({ _id: 'x', title: 'X' });
        });
    });

    describe('createPage', () => {
        it('creates and returns 201 on success', async () => {
            mockService.createPage.mockResolvedValue({ _id: 'a' });
            const res = createMockResponse();
            await controller.createPage(createMockRequest({ body: { content: 'x' } }), res);
            expect(res.status).toHaveBeenCalledWith(201);
            expect(res.json).toHaveBeenCalledWith({ _id: 'a' });
        });

        it('returns 400 when content is missing', async () => {
            const res = createMockResponse();
            await controller.createPage(createMockRequest({ body: {} }), res);
            expect(res.status).toHaveBeenCalledWith(400);
        });

        it('returns 400 when the service throws a validation error', async () => {
            mockService.createPage.mockRejectedValue(new Error('invalid'));
            const res = createMockResponse();
            await controller.createPage(createMockRequest({ body: { content: 'x' } }), res);
            expect(res.status).toHaveBeenCalledWith(400);
        });

        it('passes a curator actor for a signed-in admin', async () => {
            mockService.createPage.mockResolvedValue({ contentId: 'a' });
            const res = createMockResponse();
            await controller.createPage(
                createMockRequest({ body: { content: 'x' }, adminVia: 'user', userId: 'u1' } as Partial<Request>),
                res
            );
            expect(mockService.createPage).toHaveBeenCalledWith('x', { id: 'u1', kind: 'user', isCurator: true });
        });

        it('passes a non-curator actor for the service token', async () => {
            mockService.createPage.mockResolvedValue({ contentId: 'a' });
            const res = createMockResponse();
            await controller.createPage(
                createMockRequest({ body: { content: 'x' }, adminVia: 'service-token' } as Partial<Request>),
                res
            );
            expect(mockService.createPage).toHaveBeenCalledWith('x', { id: 'system:service-token', kind: 'system', isCurator: false });
        });

        it('returns 403 when a content hook vetoes the create', async () => {
            mockService.createPage.mockRejectedValue(new ContentError('vetoed', 'blocked'));
            const res = createMockResponse();
            await controller.createPage(createMockRequest({ body: { content: 'x' } }), res);
            expect(res.status).toHaveBeenCalledWith(403);
        });
    });

    describe('updatePage', () => {
        it('returns the updated page', async () => {
            mockService.updatePage.mockResolvedValue({ _id: 'x' });
            const res = createMockResponse();
            await controller.updatePage(
                createMockRequest({ params: { id: 'x' }, body: { content: 'x' } }),
                res
            );
            expect(res.json).toHaveBeenCalledWith({ _id: 'x' });
        });

        it('returns 404 when the page is not found', async () => {
            mockService.updatePage.mockRejectedValue(new ContentError('not-found', 'No content with id x'));
            const res = createMockResponse();
            await controller.updatePage(
                createMockRequest({ params: { id: 'x' }, body: { content: 'x' } }),
                res
            );
            expect(res.status).toHaveBeenCalledWith(404);
        });
    });

    describe('deletePage', () => {
        it('returns 204 on success', async () => {
            mockService.deletePage.mockResolvedValue(undefined);
            const res = createMockResponse();
            await controller.deletePage(createMockRequest({ params: { id: 'x' } }), res);
            expect(res.status).toHaveBeenCalledWith(204);
            expect(res.send).toHaveBeenCalled();
        });

        it('returns 404 when the page is missing', async () => {
            mockService.deletePage.mockRejectedValue(new ContentError('not-found', 'No content with id x'));
            const res = createMockResponse();
            await controller.deletePage(createMockRequest({ params: { id: 'x' } }), res);
            expect(res.status).toHaveBeenCalledWith(404);
        });
    });

    describe('restorePage', () => {
        it('returns the restored page', async () => {
            mockService.restorePage.mockResolvedValue({ contentId: 'x' });
            const res = createMockResponse();
            await controller.restorePage(createMockRequest({ params: { id: 'x' } }), res);
            expect(res.json).toHaveBeenCalledWith({ contentId: 'x' });
        });

        it('returns 409 when the page is not deleted', async () => {
            mockService.restorePage.mockRejectedValue(new ContentError('not-deleted', 'Page x is not deleted'));
            const res = createMockResponse();
            await controller.restorePage(createMockRequest({ params: { id: 'x' } }), res);
            expect(res.status).toHaveBeenCalledWith(409);
        });
    });

    describe('previewMarkdown', () => {
        it('returns 400 when content is missing', async () => {
            const res = createMockResponse();
            await controller.previewMarkdown(createMockRequest({ body: {} }), res);
            expect(res.status).toHaveBeenCalledWith(400);
        });

        it('returns the preview when content is present', async () => {
            mockService.previewMarkdown.mockResolvedValue({ html: '<h1>X</h1>', metadata: {} });
            const res = createMockResponse();
            await controller.previewMarkdown(createMockRequest({ body: { content: '# X' } }), res);
            expect(res.json).toHaveBeenCalledWith({ html: '<h1>X</h1>', metadata: {} });
        });
    });

    describe('settings', () => {
        it('returns current settings', async () => {
            mockService.getSettings.mockResolvedValue({ blacklistedRoutes: ['^/api/.*'] });
            const res = createMockResponse();
            await controller.getSettings(createMockRequest(), res);
            expect(res.json).toHaveBeenCalledWith({ blacklistedRoutes: ['^/api/.*'] });
        });

        it('updates settings', async () => {
            mockService.updateSettings.mockResolvedValue({ blacklistedRoutes: ['^/x/.*'] });
            const res = createMockResponse();
            await controller.updateSettings(
                createMockRequest({ body: { blacklistedRoutes: ['^/x/.*'] } }),
                res
            );
            expect(res.json).toHaveBeenCalledWith({ blacklistedRoutes: ['^/x/.*'] });
        });
    });

    describe('public endpoints', () => {
        it('getPublicPage returns 404 when page is unpublished and no redirect exists', async () => {
            mockService.getPublicPageBySlug.mockResolvedValue(null);
            mockService.findPublicPageByOldSlug.mockResolvedValue(null);
            const res = createMockResponse();
            await controller.getPublicPage(createMockRequest({ params: { slug: 'x' } }), res);
            expect(res.status).toHaveBeenCalledWith(404);
        });

        it('getPublicPage returns only the public metadata, never the markdown or review state', async () => {
            const createdAt = new Date('2026-01-01T00:00:00Z');
            const updatedAt = new Date('2026-02-01T00:00:00Z');
            mockService.getPublicPageBySlug.mockResolvedValue({
                contentId: 'c1',
                title: 'X',
                slug: '/x',
                oldSlugs: ['/old-x'],
                content: '---\ntitle: X\n---\n<!-- private note -->\nBody',
                description: 'About X',
                keywords: ['x'],
                published: true,
                ogImage: '/uploads/x.png',
                authorId: null,
                curation: 'pending',
                hasApprovedVersion: true,
                createdAt,
                updatedAt
            });
            const res = createMockResponse();
            await controller.getPublicPage(createMockRequest({ params: { slug: 'x' } }), res);
            expect(res.json).toHaveBeenCalledWith({
                page: {
                    title: 'X',
                    slug: '/x',
                    description: 'About X',
                    keywords: ['x'],
                    ogImage: '/uploads/x.png',
                    createdAt,
                    updatedAt
                },
                requestedSlug: '/x',
                trail: []
            });
        });

        /**
         * The trail is looked up by content id, not by the requested slug,
         * which is what lets a page at any address sit under any root.
         */
        it('getPublicPage sends the breadcrumb trail the page structure gives the page', async () => {
            mockService.getPublicPageBySlug.mockResolvedValue({
                contentId: 'c1',
                title: 'X',
                slug: '/p/x',
                oldSlugs: [],
                content: '',
                published: true,
                authorId: null,
                createdAt: new Date('2026-01-01T00:00:00Z'),
                updatedAt: new Date('2026-01-01T00:00:00Z')
            });
            mockTrails.resolve.mockResolvedValue([{ label: 'Articles', url: '/articles' }]);

            const res = createMockResponse();
            await controller.getPublicPage(createMockRequest({ params: { slug: '/p/x' } }), res);

            expect(mockTrails.resolve).toHaveBeenCalledWith('c1');
            expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
                trail: [{ label: 'Articles', url: '/articles' }]
            }));
        });

        it('renderPublicPage returns rendered HTML and metadata', async () => {
            mockService.renderPublicPageBySlug.mockResolvedValue({
                html: '<h1>X</h1>',
                metadata: { title: 'X' }
            });
            const res = createMockResponse();
            await controller.renderPublicPage(createMockRequest({ params: { slug: 'x' } }), res);
            expect(res.json).toHaveBeenCalledWith({
                html: '<h1>X</h1>',
                metadata: { title: 'X' },
                embeds: [],
                currentSlug: '/x',
                requestedSlug: '/x'
            });
        });

        it('renderPublicPage resolves embedded widgets against the current slug in English', async () => {
            const widget = { id: 'core:world-clocks', zone: 'embed', pluginId: 'core', order: 0, data: {} };
            mockEmbeds.resolve.mockResolvedValue([widget]);
            mockService.renderPublicPageBySlug.mockResolvedValue({ html: '<tr-widget></tr-widget>', metadata: {} });
            const res = createMockResponse();
            await controller.renderPublicPage(createMockRequest({ params: { slug: 'x' } }), res);
            expect(mockEmbeds.resolve).toHaveBeenCalledWith('<tr-widget></tr-widget>', '/x', 'en');
            expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ embeds: [widget] }));
        });

        it('renderPublicPage falls back through a redirect on miss', async () => {
            mockService.renderPublicPageBySlug
                .mockResolvedValueOnce(null)
                .mockResolvedValueOnce({ html: '<h1>Y</h1>', metadata: { title: 'Y' } });
            mockService.findPublicPageByOldSlug.mockResolvedValue({ slug: '/y', published: true });

            const res = createMockResponse();
            await controller.renderPublicPage(createMockRequest({ params: { slug: 'x' } }), res);
            expect(res.json).toHaveBeenCalledWith({
                html: '<h1>Y</h1>',
                metadata: { title: 'Y' },
                embeds: [],
                currentSlug: '/y',
                requestedSlug: '/x'
            });
        });

        it('public endpoints answer a failure with a generic 500 and log the detail', async () => {
            const failure = new Error('connect ECONNREFUSED 10.0.0.5:27017');
            mockService.getPublicPageBySlug.mockRejectedValue(failure);
            mockService.renderPublicPageBySlug.mockRejectedValue(failure);

            const getRes = createMockResponse();
            await controller.getPublicPage(createMockRequest({ params: { slug: 'x' } }), getRes);
            const renderRes = createMockResponse();
            await controller.renderPublicPage(createMockRequest({ params: { slug: 'x' } }), renderRes);

            expect(getRes.status).toHaveBeenCalledWith(500);
            expect(getRes.json).toHaveBeenCalledWith({ error: 'Failed to get page' });
            expect(renderRes.status).toHaveBeenCalledWith(500);
            expect(renderRes.json).toHaveBeenCalledWith({ error: 'Failed to render page' });
            expect(mockLogger.error).toHaveBeenCalledWith({ error: failure, slug: 'x' }, 'Failed to get public page');
            expect(mockLogger.error).toHaveBeenCalledWith({ error: failure, slug: 'x' }, 'Failed to render public page');
        });
    });
});
