/**
 * @fileoverview HTTP handlers for the page structure.
 *
 * The admin handlers back the Structure tab of `/system/pages`: listing the
 * roots, creating, changing, and deleting a root, and setting the pages under
 * one. Every change answers with the whole structure, because moving a page
 * changes two roots at once and the tab redraws from one consistent copy.
 *
 * The one public handler serves a root's landing page to the site's page
 * route.
 */

import type { Request, Response } from 'express';
import type { IPageStructureService, ISystemLogService } from '@/types';
import { DEFAULT_LANGUAGE } from '@/types';
import { PageStructureError } from '../services/PageStructureError.js';

/**
 * Controller for the page structure endpoints.
 */
export class PageStructureController {
    /**
     * @param structure - The page structure service.
     * @param logger - The pages module's logger.
     */
    constructor(
        private readonly structure: IPageStructureService,
        private readonly logger: ISystemLogService
    ) {}

    // ============================================================================
    // Admin endpoints
    // ============================================================================

    /**
     * List every root with its pages.
     *
     * @param _req - Unused.
     * @param res - Receives `{ roots }`.
     */
    async listRoots(_req: Request, res: Response): Promise<void> {
        try {
            res.json({ roots: await this.structure.listRoots() });
        } catch (error) {
            this.sendError(res, 'Failed to list the page structure', error);
        }

        return;
    }

    /**
     * Create a root.
     *
     * @param req - Body: `{ label, url, description?, seoTitle?, servesLandingPage?, order? }`.
     * @param res - Receives `{ roots }` (201), the structure after the change.
     */
    async createRoot(req: Request, res: Response): Promise<void> {
        try {
            await this.structure.createRoot(req.body ?? {});
            res.status(201).json({ roots: await this.structure.listRoots() });
        } catch (error) {
            this.sendError(res, 'Failed to create the root', error);
        }

        return;
    }

    /**
     * Change a root's fields.
     *
     * @param req - Params: `rootId`. Body: the fields to change.
     * @param res - Receives `{ roots }`, the structure after the change.
     */
    async updateRoot(req: Request, res: Response): Promise<void> {
        try {
            await this.structure.updateRoot(req.params.rootId, req.body ?? {});
            res.json({ roots: await this.structure.listRoots() });
        } catch (error) {
            this.sendError(res, 'Failed to update the root', error);
        }

        return;
    }

    /**
     * Delete a root. Its pages stay; they are only no longer placed.
     *
     * @param req - Params: `rootId`.
     * @param res - Receives `{ roots }`, the structure after the change.
     */
    async deleteRoot(req: Request, res: Response): Promise<void> {
        try {
            await this.structure.deleteRoot(req.params.rootId);
            res.json({ roots: await this.structure.listRoots() });
        } catch (error) {
            this.sendError(res, 'Failed to delete the root', error);
        }

        return;
    }

    /**
     * Replace the ordered list of pages under a root.
     *
     * @param req - Params: `rootId`. Body: `{ pageIds }`, content ids in landing-page order.
     * @param res - Receives `{ roots }`, the structure after the change.
     */
    async setRootPages(req: Request, res: Response): Promise<void> {
        try {
            await this.structure.setRootPages(req.params.rootId, req.body?.pageIds);
            res.json({ roots: await this.structure.listRoots() });
        } catch (error) {
            this.sendError(res, 'Failed to set the pages of the root', error);
        }

        return;
    }

    // ============================================================================
    // Public endpoint (no auth required)
    // ============================================================================

    /**
     * Get the landing page this module serves at an address.
     *
     * @param req - Query: `url` (the address without a language prefix) and
     *   `language` (optional; English when absent).
     * @param res - Receives `{ landing }`, or 404 when no root serves a
     *   landing page there or it has nothing to list in that language.
     */
    async getLanding(req: Request, res: Response): Promise<void> {
        try {
            const url = typeof req.query.url === 'string' ? req.query.url : '';
            const language = typeof req.query.language === 'string' && req.query.language
                ? req.query.language
                : DEFAULT_LANGUAGE;
            const landing = url ? await this.structure.getLanding(url, language) : null;

            if (landing) {
                res.json({ landing });
            } else {
                res.status(404).json({ error: 'Landing page not found' });
            }
        } catch (error) {
            // The caller is anonymous, so the response names no internal
            // detail; the log keeps the error for operators.
            this.logger.error({ error, url: req.query.url }, 'Failed to get a page structure landing page');
            res.status(500).json({ error: 'Failed to get landing page' });
        }

        return;
    }

    // ============================================================================
    // Helpers
    // ============================================================================

    /**
     * Answer an admin request that failed. A refusal from the service carries
     * a message written for the admin and takes 400, or 404 when the root is
     * gone; anything else is logged and answered with 500.
     *
     * @param res - The response to answer.
     * @param label - The `error` field, naming the operation that failed.
     * @param error - What the service threw.
     */
    private sendError(res: Response, label: string, error: unknown): void {
        if (error instanceof PageStructureError) {
            res.status(error.code === 'not-found' ? 404 : 400).json({ error: label, message: error.message });
        } else {
            this.logger.error({ error }, label);
            res.status(500).json({ error: label, message: error instanceof Error ? error.message : 'Unknown error' });
        }

        return;
    }
}
