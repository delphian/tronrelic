/**
 * @fileoverview The public widget fetch, `GET /api/widgets`.
 *
 * The frontend calls this while rendering a page, and again from the browser
 * when a visitor moves between pages, to get every widget placed on a route
 * with its data already fetched. The frontend forwards the visitor's headers
 * on the server-side call, so the route hands them to per-visitor widget
 * fetchers as an `IWidgetVisitor`.
 */

import { Router, type Request, type Response, type NextFunction } from 'express';
import type { IWidgetVisitor, IZoneLayoutConfig } from '@/types';
import { DEFAULT_LANGUAGE, LANGUAGE_CODE_PATTERN } from '@/types';
import { WidgetsService } from '../../modules/widgets/widgets.service.js';
import { logger } from '../../lib/logger.js';

/**
 * Headers a widget fetcher never receives. The browser's own refetch carries
 * the session cookie, and a plugin fetcher has no business reading it or
 * passing it on; the server-side call never forwards it, so leaving it out
 * also keeps the two calls alike.
 */
const WITHHELD_HEADERS = new Set(['cookie', 'authorization', 'x-admin-token']);

/**
 * Describe the requesting visitor to per-visitor widget fetchers.
 *
 * @param req - The widget fetch request; its headers are the visitor's,
 *   forwarded by the frontend or sent by the browser.
 * @returns The visitor's headers without credentials, and the address
 *   Express resolved from the forwarded chain.
 */
function toWidgetVisitor(req: Request): IWidgetVisitor {
    const headers: Record<string, string | string[] | undefined> = {};
    for (const [name, value] of Object.entries(req.headers)) {
        if (!WITHHELD_HEADERS.has(name)) {
            headers[name] = value;
        }
    }
    return { headers, ip: req.ip };
}

/**
 * Widget SSR API router.
 *
 * Single endpoint: fetches the widgets matching a route with their
 * pre-fetched data, ready to be embedded in the SSR response. The
 * unified `IWidgetsService` (singleton, registered as `'widgets'` on
 * the service registry) is the only consumer entry point; admin reads
 * live at `/api/admin/system/widgets/*`.
 */
export function widgetRouter(): Router {
    const router = Router();

    /**
     * GET /api/widgets?route=<path>&params=<json>&language=<code>
     *
     * Fetch widgets for a specific route with pre-fetched data.
     *
     * Query params:
     * - route: URL path to match against placement routes (e.g., '/', '/tools/energy-estimator')
     * - params: Optional JSON-encoded route parameters (e.g., '{"slug":"about-us"}')
     * - language: Optional language of the page; English when absent or malformed
     *
     * Returns:
     * {
     *   widgets: [
     *     {
     *       id: 'widget-type-id',
     *       zone: 'main-after',
     *       pluginId: 'plugin-id',
     *       order: 10,
     *       title: 'Widget Title',
     *       data: { ... }
     *     }
     *   ],
     *   // Effective flexbox layout per zone id, so the SSR renderer can
     *   // arrange each zone's widgets as flex items without a second call.
     *   zones: { 'main-after': { flexDirection: 'column', ... } }
     * }
     */
    router.get('/', async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const { route, params: paramsJson } = req.query;

            if (typeof route !== 'string' || !route) {
                res.status(400).json({
                    error: 'A single string `route` query parameter is required.'
                });
                return;
            }

            let params: Record<string, string> = {};
            if (typeof paramsJson === 'string' && paramsJson) {
                try {
                    const parsedParams = JSON.parse(paramsJson);
                    if (typeof parsedParams !== 'object' || parsedParams === null || Array.isArray(parsedParams)) {
                        res.status(400).json({
                            error: '`params` query parameter must be a JSON object.'
                        });
                        return;
                    }
                    params = parsedParams;
                } catch {
                    res.status(400).json({
                        error: 'Invalid JSON in `params` query parameter.'
                    });
                    return;
                }
            }

            // Lazy lookup — the service singleton is configured by
            // `WidgetsModule.init()`, which runs before the HTTP server
            // accepts connections.
            // The page's language, for fetchers whose content is translated.
            // Anything that is not a language code falls back to English
            // rather than becoming a cache key.
            const requestedLanguage = typeof req.query.language === 'string' ? req.query.language : '';
            const language = LANGUAGE_CODE_PATTERN.test(requestedLanguage) ? requestedLanguage : DEFAULT_LANGUAGE;

            const service = WidgetsService.getInstance();
            const widgets = await service.fetchWidgetsForRoute(route, params, language, toWidgetVisitor(req));

            // Flatten the zone snapshot to a zoneId → layoutConfig map so
            // the frontend can apply each zone's flexbox layout to its
            // container without resolving the full snapshot client-side.
            const zones: Record<string, IZoneLayoutConfig> = {};
            for (const track of service.listZones().tracks) {
                for (const zone of track.zones) {
                    zones[zone.id] = zone.layoutConfig;
                }
            }

            res.json({ widgets, zones });
        } catch (error) {
            logger.error('Error fetching widgets', {
                error: error instanceof Error ? error.message : String(error),
                route: req.query.route
            });
            next(error);
        }
    });

    return router;
}
