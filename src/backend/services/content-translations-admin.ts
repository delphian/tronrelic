/**
 * @fileoverview Admin HTTP surface for content translations, mounted at
 * `/api/admin/content` behind `requireAdmin`.
 *
 * The translation editor serves every translatable content type, so its routes
 * belong to core rather than to the module or plugin that owns the content.
 * The same holds for the localization page's Content and Languages tabs, which
 * list and count every translatable item of every type from here. The
 * handlers only translate HTTP: they read the request, call
 * `IContentTranslationService`, and map a refusal to a status. A signed-in
 * admin is a curator and may change translations; the shared service token is
 * not, and is refused with 403, because translations are not reviewed.
 *
 * @module backend/services/content-translations-admin
 */

import { Router } from 'express';
import type { Request, Response } from 'express';
import type { ContentTranslationFilter, IContentTranslationService, ISystemLogService } from '@/types';
import { createRateLimiter } from '../api/middleware/rate-limit.js';
import { actorFromAdminRequest } from './content-actor.js';
import { isContentError } from './content-error.js';
import { CONTENT_ERROR_STATUS, sendContentWriteError } from './content-http.js';
import { ContentTranslationInputError } from './content-translation-errors.js';
import type { ContentTranslationSuggestionJobs } from './ContentTranslationSuggestionJobs.js';

/**
 * Read a query value given at most once. Express parses a repeated or
 * bracketed parameter into an array or object, which would otherwise reach
 * the service as something other than text.
 *
 * @param value - The raw `req.query` value.
 * @param name - The parameter's name, for the refusal message.
 * @returns The trimmed text, or undefined when the parameter is absent or empty.
 * @throws ContentTranslationInputError when the parameter is not plain text.
 */
function readQueryText(value: unknown, name: string): string | undefined {
    if (value !== undefined && typeof value !== 'string') {
        throw new ContentTranslationInputError(`${name} must be given once, as text`);
    }
    const text = typeof value === 'string' ? value.trim() : '';

    return text === '' ? undefined : text;
}

/**
 * Read a numeric query value. Text that is not a number becomes `NaN`, which
 * the service refuses, so a mistyped page size is reported rather than
 * replaced by the default.
 *
 * @param value - The raw `req.query` value.
 * @param name - The parameter's name, for the refusal message.
 * @returns The number, or undefined when the parameter is absent.
 */
function readQueryNumber(value: unknown, name: string): number | undefined {
    const text = readQueryText(value, name);

    return text === undefined ? undefined : Number(text);
}

/**
 * Controller for the content translation admin routes.
 */
export class ContentTranslationsController {
    /**
     * @param translations - The core content translation service.
     * @param suggestionJobs - Runs AI suggestions in the background.
     * @param logger - Scoped logger.
     */
    constructor(
        private readonly translations: IContentTranslationService,
        private readonly suggestionJobs: Pick<ContentTranslationSuggestionJobs, 'start' | 'get' | 'discard'>,
        private readonly logger: ISystemLogService
    ) {}

    /**
     * Load an item's English source and every translation of it.
     *
     * @param req - Params: `typeId`, `id`.
     * @param res - Receives `IContentTranslationOverview`.
     */
    getOverview = async (req: Request, res: Response): Promise<void> => {
        try {
            res.json(await this.translations.getOverview(req.params.typeId, req.params.id));
        } catch (error) {
            // A read has no validation step, so anything but a content
            // refusal is a server failure.
            this.logger.error({ error, typeId: req.params.typeId, id: req.params.id }, 'Failed to load content translations');
            res.status(isContentError(error) ? CONTENT_ERROR_STATUS[error.code] : 500).json({
                error: 'Failed to load translations',
                message: error instanceof Error ? error.message : 'Unknown error'
            });
        }

        return;
    };

    /**
     * Summarize the translations of the items in an admin list.
     *
     * @param req - Params: `typeId`. Query: `ids`, comma-separated content ids.
     * @param res - Receives `{ statuses }`, keyed by content id.
     */
    getStatuses = async (req: Request, res: Response): Promise<void> => {
        try {
            const raw = typeof req.query.ids === 'string' ? req.query.ids : '';
            const ids = raw.split(',').map((id) => id.trim()).filter((id) => id !== '');
            res.json({ statuses: await this.translations.summarizeTranslations(req.params.typeId, ids) });
        } catch (error) {
            this.logger.error({ error, typeId: req.params.typeId }, 'Failed to summarize content translations');
            res.status(isContentError(error) ? CONTENT_ERROR_STATUS[error.code] : 500).json({
                error: 'Failed to load translation status',
                message: error instanceof Error ? error.message : 'Unknown error'
            });
        }

        return;
    };

    /**
     * List every translatable content type with its live item count, for the
     * localization page's Content tab type picker.
     *
     * @param _req - Unused.
     * @param res - Receives `{ types }` (`ITranslatableContentTypeSummary[]`).
     */
    listTranslatableTypes = async (_req: Request, res: Response): Promise<void> => {
        try {
            res.json({ types: await this.translations.listTranslatableTypes() });
        } catch (error) {
            this.sendReadError(res, 'Failed to load translatable content types', error, {});
        }

        return;
    };

    /**
     * Count each language's content translations across every translatable
     * type, for the localization page's Languages tab.
     *
     * @param req - Query: `languages`, comma-separated language codes; absent
     *   or empty counts nothing.
     * @param res - Receives `{ progress }` (`IContentTranslationProgress[]`);
     *   400 for a malformed code or `en`.
     */
    getTranslationProgress = async (req: Request, res: Response): Promise<void> => {
        try {
            const languages = (readQueryText(req.query.languages, 'languages') ?? '')
                .split(',')
                .map((code) => code.trim())
                .filter((code) => code !== '');
            res.json({ progress: await this.translations.summarizeLanguages(languages) });
        } catch (error) {
            this.sendReadError(res, 'Failed to load content translation progress', error, {});
        }

        return;
    };

    /**
     * List one page of a translatable type's items for the localization
     * page's Content tab.
     *
     * @param req - Params: `typeId`. Query: `language`, `status` (a
     *   `ContentTranslationFilter`), `limit`, `offset`.
     * @param res - Receives `IContentTranslationItemPage`; 400 for an unknown
     *   status, a status without a language, a malformed language, or a
     *   non-numeric `limit` or `offset`.
     */
    listTranslationItems = async (req: Request, res: Response): Promise<void> => {
        try {
            res.json(await this.translations.listTranslationItems({
                typeId: req.params.typeId,
                language: readQueryText(req.query.language, 'language'),
                // The service checks the value against every filter it offers.
                status: readQueryText(req.query.status, 'status') as ContentTranslationFilter | undefined,
                limit: readQueryNumber(req.query.limit, 'limit'),
                offset: readQueryNumber(req.query.offset, 'offset')
            }));
        } catch (error) {
            this.sendReadError(res, 'Failed to load translatable items', error, { typeId: req.params.typeId });
        }

        return;
    };

    /**
     * Create or replace one translation.
     *
     * @param req - Params: `typeId`, `id`, `language`. Body: `{ values, published, custom? }`;
     *   a `custom` that is not a boolean is ignored and the current setting kept.
     * @param res - Receives `{ translation }`.
     */
    saveTranslation = async (req: Request, res: Response): Promise<void> => {
        try {
            const body = req.body ?? {};
            const translation = await this.translations.saveTranslation(
                req.params.typeId,
                req.params.id,
                req.params.language,
                {
                    values: body.values,
                    published: body.published === true,
                    ...(typeof body.custom === 'boolean' ? { custom: body.custom } : {})
                },
                actorFromAdminRequest(req)
            );
            await this.suggestionJobs.discard(req.params.id, req.params.language);
            res.json({ translation });
        } catch (error) {
            this.logger.warn({ error, ...req.params }, 'Failed to save content translation');
            sendContentWriteError(res, 'Failed to save translation', error);
        }

        return;
    };

    /**
     * Soft-delete one translation.
     *
     * @param req - Params: `typeId`, `id`, `language`.
     * @param res - Receives 204.
     */
    deleteTranslation = async (req: Request, res: Response): Promise<void> => {
        try {
            await this.translations.deleteTranslation(req.params.typeId, req.params.id, req.params.language, actorFromAdminRequest(req));
            res.status(204).send();
        } catch (error) {
            this.logger.warn({ error, ...req.params }, 'Failed to delete content translation');
            sendContentWriteError(res, 'Failed to delete translation', error);
        }

        return;
    };

    /**
     * Restore one soft-deleted translation.
     *
     * @param req - Params: `typeId`, `id`, `language`.
     * @param res - Receives `{ translation }`.
     */
    restoreTranslation = async (req: Request, res: Response): Promise<void> => {
        try {
            const translation = await this.translations.restoreTranslation(
                req.params.typeId,
                req.params.id,
                req.params.language,
                actorFromAdminRequest(req)
            );
            res.json({ translation });
        } catch (error) {
            this.logger.warn({ error, ...req.params }, 'Failed to restore content translation');
            sendContentWriteError(res, 'Failed to restore translation', error);
        }

        return;
    };

    /**
     * Start an AI translation in the background and answer at once, because
     * the model can take longer than the proxy keeps a silent request open.
     * No translation is saved.
     *
     * @param req - Params: `typeId`, `id`, `language`. Body: `{ reuse? }`;
     *   `true` accepts a finished, unused suggestion of the current English.
     * @param res - Receives 202 with `{ job }`. A failure of the model or its
     *   provider is reported on the job, not here.
     */
    startSuggestion = async (req: Request, res: Response): Promise<void> => {
        try {
            const job = await this.suggestionJobs.start(
                req.params.typeId,
                req.params.id,
                req.params.language,
                actorFromAdminRequest(req),
                req.body?.reuse === true
            );
            res.status(202).json({ job });
        } catch (error) {
            this.sendReadError(res, 'Failed to start translation suggestion', error, { ...req.params });
        }

        return;
    };

    /**
     * Report the latest AI translation job for an item and language.
     *
     * @param req - Params: `typeId`, `id`, `language`.
     * @param res - Receives `{ job }`, null when there is none.
     */
    getSuggestion = async (req: Request, res: Response): Promise<void> => {
        try {
            const job = await this.suggestionJobs.get(req.params.typeId, req.params.id, req.params.language);
            res.json({ job });
        } catch (error) {
            this.sendReadError(res, 'Failed to read translation suggestion', error, { ...req.params });
        }

        return;
    };

    /**
     * Read the AI settings for translation suggestions.
     *
     * @param _req - Unused.
     * @param res - Receives `{ settings }`.
     */
    getSettings = async (_req: Request, res: Response): Promise<void> => {
        try {
            res.json({ settings: await this.translations.getSettings() });
        } catch (error) {
            this.logger.error({ error }, 'Failed to read content translation settings');
            res.status(500).json({ error: 'Failed to read settings' });
        }

        return;
    };

    /**
     * Change the AI settings for translation suggestions.
     *
     * @param req - Body: `{ systemPrompt?, providerId?, model? }`.
     * @param res - Receives `{ settings }`; 400 for an invalid value.
     */
    updateSettings = async (req: Request, res: Response): Promise<void> => {
        try {
            const { systemPrompt, providerId, model } = req.body ?? {};
            res.json({ settings: await this.translations.updateSettings({ systemPrompt, providerId, model }) });
        } catch (error) {
            this.logger.warn({ error }, 'Failed to update content translation settings');
            res.status(400).json({
                error: 'Failed to update settings',
                message: error instanceof Error ? error.message : 'Unknown error'
            });
        }

        return;
    };

    /**
     * Answer a failed listing read or suggestion request with the status its
     * cause deserves, so those routes report failures the same way. A
     * content service refusal takes its mapped status, a request the caller
     * can fix is a 400, and anything else is a 500 logged as an error, since
     * only then is something wrong on the server.
     *
     * @param res - The response to write.
     * @param label - The `error` field, naming the read that failed.
     * @param error - The caught error.
     * @param context - Request details recorded with the log line.
     */
    private sendReadError(res: Response, label: string, error: unknown, context: Record<string, unknown>): void {
        let status = 500;
        if (isContentError(error)) {
            status = CONTENT_ERROR_STATUS[error.code];
        } else if (error instanceof ContentTranslationInputError) {
            status = 400;
        }
        if (status >= 500) {
            this.logger.error({ error, ...context }, label);
        } else {
            this.logger.warn({ error, ...context }, label);
        }
        res.status(status).json({
            error: label,
            ...(isContentError(error) ? { code: error.code } : {}),
            message: error instanceof Error ? error.message : 'Unknown error'
        });

        return;
    }
}

/**
 * Build the admin router. Admin authentication is applied at mount time by
 * the caller, as for the other core admin routers, so the factory stays usable
 * from tests without the auth middleware. This is the only router mounted at
 * `/api/admin/content`; the content-type and content-router views sit under
 * `/api/admin/system/`. The one-segment routes (`/translation-settings`,
 * `/translatable-types`, `/translation-progress`) are declared before the
 * `/:typeId/...` routes so a type id can never capture them. A type id is
 * namespaced as `<provider>:<name>`, so it never equals one of those names.
 *
 * @param controller - Controller bound to the content translation service.
 * @returns The router.
 */
export function createContentTranslationsAdminRouter(controller: ContentTranslationsController): Router {
    const router = Router();

    router.get('/translation-settings', controller.getSettings);
    router.patch('/translation-settings', controller.updateSettings);
    router.get('/translatable-types', controller.listTranslatableTypes);
    router.get('/translation-progress', controller.getTranslationProgress);

    // Two segments, so neither can collide with the three-segment item routes
    // below, and their fixed second segments differ from each other.
    router.get('/:typeId/translation-status', controller.getStatuses);
    router.get('/:typeId/translation-items', controller.listTranslationItems);
    router.get('/:typeId/:id/translations', controller.getOverview);
    router.put('/:typeId/:id/translations/:language', controller.saveTranslation);
    router.delete('/:typeId/:id/translations/:language', controller.deleteTranslation);
    router.post('/:typeId/:id/translations/:language/restore', controller.restoreTranslation);
    // Each suggestion is a paid model call, so it carries its own ceiling on
    // top of the admin limiter, matching the localization Suggest route.
    router.post(
        '/:typeId/:id/translations/:language/suggest',
        createRateLimiter({ windowSeconds: 60, maxRequests: 20, keyPrefix: 'content-translation-suggestions' }),
        controller.startSuggestion
    );
    // Polled every few seconds while a job runs, under the admin limiter only.
    router.get('/:typeId/:id/translations/:language/suggest', controller.getSuggestion);

    return router;
}
