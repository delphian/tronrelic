/// <reference types="vitest" />

/**
 * @fileoverview Tests for the page structure controller and for the trail the
 * translated page metadata endpoint sends.
 *
 * The Structure tab shows a refusal's message to the admin and redraws from
 * the structure each change returns, and the landing endpoint is anonymous,
 * so these pin the status each outcome takes and what leaves the server.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Request, Response } from 'express';
import { PageStructureController } from '../api/page-structure.controller.js';
import { PageTranslationsController } from '../api/page-translations.controller.js';
import { PageStructureError } from '../services/PageStructureError.js';

const mockLogger = {
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
    child: vi.fn(() => mockLogger)
} as any;

/** Build a request with only the parts a handler reads. */
function createMockRequest(overrides: Partial<Request> = {}): Request {
    return { params: {}, query: {}, body: {}, ...overrides } as Request;
}

/** Build a response whose `status` and `json` calls can be inspected. */
function createMockResponse(): Response {
    const res = {
        status: vi.fn().mockReturnThis(),
        json: vi.fn().mockReturnThis()
    };

    return res as unknown as Response;
}

describe('PageStructureController', () => {
    let structure: Record<string, ReturnType<typeof vi.fn>>;
    let controller: PageStructureController;
    const roots = [{ id: 'r1', label: 'Articles', url: '/articles', description: '', servesLandingPage: true, order: 10, pages: [] }];

    beforeEach(() => {
        vi.clearAllMocks();
        structure = {
            listRoots: vi.fn().mockResolvedValue(roots),
            createRoot: vi.fn().mockResolvedValue(roots[0]),
            updateRoot: vi.fn().mockResolvedValue(roots[0]),
            deleteRoot: vi.fn().mockResolvedValue(undefined),
            setRootPages: vi.fn().mockResolvedValue(roots[0]),
            getTrail: vi.fn().mockResolvedValue([]),
            getLanding: vi.fn().mockResolvedValue(null),
            listLandingAddresses: vi.fn().mockResolvedValue([])
        };
        controller = new PageStructureController(structure as any, mockLogger);
    });

    it('listRoots returns the structure', async () => {
        const res = createMockResponse();
        await controller.listRoots(createMockRequest(), res);
        expect(res.json).toHaveBeenCalledWith({ roots });
    });

    it('createRoot answers 201 with the structure after the change', async () => {
        const res = createMockResponse();
        await controller.createRoot(createMockRequest({ body: { label: 'Articles', url: '/articles' } }), res);
        expect(structure.createRoot).toHaveBeenCalledWith({ label: 'Articles', url: '/articles' });
        expect(res.status).toHaveBeenCalledWith(201);
        expect(res.json).toHaveBeenCalledWith({ roots });
    });

    it('setRootPages passes the root id and the ordered page ids', async () => {
        const res = createMockResponse();
        await controller.setRootPages(createMockRequest({ params: { rootId: 'r1' }, body: { pageIds: ['b', 'a'] } }), res);
        expect(structure.setRootPages).toHaveBeenCalledWith('r1', ['b', 'a']);
        expect(res.json).toHaveBeenCalledWith({ roots });
    });

    it('answers a refused change with 400 and the message written for the admin', async () => {
        structure.updateRoot.mockRejectedValue(new PageStructureError('invalid', 'A root needs a name'));
        const res = createMockResponse();
        await controller.updateRoot(createMockRequest({ params: { rootId: 'r1' }, body: { label: '' } }), res);
        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith({ error: 'Failed to update the root', message: 'A root needs a name' });
        expect(mockLogger.error).not.toHaveBeenCalled();
    });

    it('answers a missing root with 404', async () => {
        structure.deleteRoot.mockRejectedValue(new PageStructureError('not-found', 'That root no longer exists.'));
        const res = createMockResponse();
        await controller.deleteRoot(createMockRequest({ params: { rootId: 'gone' } }), res);
        expect(res.status).toHaveBeenCalledWith(404);
    });

    it('answers an unexpected failure with 500 and logs it', async () => {
        const failure = new Error('connection lost');
        structure.listRoots.mockRejectedValue(failure);
        const res = createMockResponse();
        await controller.listRoots(createMockRequest(), res);
        expect(res.status).toHaveBeenCalledWith(500);
        expect(mockLogger.error).toHaveBeenCalledWith({ error: failure }, 'Failed to list the page structure');
    });

    describe('getLanding', () => {
        it('returns the landing page in the requested language', async () => {
            const landing = { label: 'Articles', url: '/articles', description: '', cards: [{ slug: '/p/a', title: 'A', description: '', updatedAt: '2026-01-01T00:00:00.000Z' }] };
            structure.getLanding.mockResolvedValue(landing);
            const res = createMockResponse();
            await controller.getLanding(createMockRequest({ query: { url: '/articles', language: 'ru' } }), res);
            expect(structure.getLanding).toHaveBeenCalledWith('/articles', 'ru');
            expect(res.json).toHaveBeenCalledWith({ landing });
        });

        it('asks for English when no language is given', async () => {
            const res = createMockResponse();
            await controller.getLanding(createMockRequest({ query: { url: '/articles' } }), res);
            expect(structure.getLanding).toHaveBeenCalledWith('/articles', 'en');
        });

        it('answers 404 when nothing is served there, or no address was given', async () => {
            const missing = createMockResponse();
            await controller.getLanding(createMockRequest({ query: { url: '/nowhere' } }), missing);
            expect(missing.status).toHaveBeenCalledWith(404);

            const noUrl = createMockResponse();
            await controller.getLanding(createMockRequest(), noUrl);
            expect(noUrl.status).toHaveBeenCalledWith(404);
            expect(structure.getLanding).toHaveBeenCalledTimes(1);
        });

        /** The caller is anonymous, so the failure detail stays in the log. */
        it('answers a failure with a generic 500', async () => {
            structure.getLanding.mockRejectedValue(new Error('connect ECONNREFUSED 10.0.0.5:27017'));
            const res = createMockResponse();
            await controller.getLanding(createMockRequest({ query: { url: '/articles' } }), res);
            expect(res.status).toHaveBeenCalledWith(500);
            expect(res.json).toHaveBeenCalledWith({ error: 'Failed to get landing page' });
        });
    });
});

describe('PageTranslationsController.getPublicTranslation', () => {
    /**
     * A translation shares its page's content id, and the structure places
     * pages by that id, so a translated page must get the same trail as its
     * English page.
     */
    it('sends the trail of the English page the translation belongs to', async () => {
        const metadata = { title: 'Бета', slug: '/p/b', createdAt: new Date(), updatedAt: new Date() };
        const translationService = { getPublicTranslationMetadata: vi.fn().mockResolvedValue(metadata), renderPublicTranslation: vi.fn() };
        const pageService = { getPublicPageBySlug: vi.fn().mockResolvedValue({ contentId: 'c9', slug: '/p/b' }), findPublicPageByOldSlug: vi.fn() };
        const trails = { resolve: vi.fn().mockResolvedValue([{ label: 'Articles', url: '/articles' }]) };
        const controller = new PageTranslationsController(translationService as any, pageService as any, { resolve: vi.fn() } as any, mockLogger, trails as any);

        const res = createMockResponse();
        await controller.getPublicTranslation(createMockRequest({ params: { slug: '/p/b' }, query: { language: 'ru' } }), res, vi.fn());

        expect(trails.resolve).toHaveBeenCalledWith('c9');
        expect(res.json).toHaveBeenCalledWith({
            page: metadata,
            requestedSlug: '/p/b',
            trail: [{ label: 'Articles', url: '/articles' }]
        });
    });
});
