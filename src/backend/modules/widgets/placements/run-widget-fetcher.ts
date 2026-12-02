/**
 * @fileoverview Runs one widget data fetcher with the guards SSR needs.
 *
 * A placed widget and a widget embedded in a page body both run their type's
 * data fetcher while a page is being rendered. One slow or broken fetcher
 * must not hold up or break the page, and its result is embedded in the
 * response as JSON. Both callers use this one function so the guards cannot
 * drift apart.
 *
 * - Each fetch is limited to `WIDGET_FETCH_TIMEOUT_MS`, or to a shorter
 *   limit the caller passes when the fetch must finish inside what is left
 *   of a request's overall budget.
 * - The result must survive a JSON round trip (no BigInt, cycles, or functions).
 * - A bare `null` result means "nothing to render" and skips the widget, so a
 *   fetcher that must still mount its component wraps an empty value, as the
 *   block ticker's `{ block: null }` does.
 * - Any failure is logged and skips the widget; nothing is thrown.
 * - Only a per-visitor type's fetcher receives the visitor.
 */

import type { ISystemLogService, IWidgetPlacementContext, IWidgetType, IWidgetVisitor } from '@/types';

/** Per-fetch time limit, in milliseconds. */
export const WIDGET_FETCH_TIMEOUT_MS = 5000;

/**
 * Run a widget type's data fetcher under the time limit and check that its
 * result can be sent as JSON.
 *
 * @param type - The registered widget type whose fetcher runs.
 * @param route - The page path, passed to the fetcher.
 * @param params - The page's route params, passed to the fetcher.
 * @param placement - Settings, id, and language, passed to the fetcher.
 * @param logger - Records a failed, timed-out, or non-serializable fetch.
 * @param logContext - Fields that identify the widget in the log entry.
 * @param visitor - The request being rendered for. Passed on only when the
 *   type is per-visitor, so a shared fetcher can never come to depend on it.
 * @param timeoutMs - How long this fetch may take. The placement resolver
 *   passes what is left of the request's budget for per-visitor fetchers,
 *   which run after the shared ones; every other caller takes the default.
 * @returns The JSON-safe data, or null when the widget should not render.
 */
export async function runWidgetFetcher(
    type: IWidgetType,
    route: string,
    params: Record<string, string>,
    placement: IWidgetPlacementContext,
    logger: ISystemLogService,
    logContext: Record<string, unknown>,
    visitor?: IWidgetVisitor,
    timeoutMs: number = WIDGET_FETCH_TIMEOUT_MS
): Promise<unknown> {
    let timerId: NodeJS.Timeout | undefined;
    let result: unknown = null;
    try {
        const timeoutPromise = new Promise<never>((_, reject) => {
            timerId = setTimeout(() => reject(new Error('Widget fetch timeout')), Math.max(0, timeoutMs));
        });
        const pending = type.perVisitor
            ? type.defaultDataFetcher(route, params, placement, visitor)
            : type.defaultDataFetcher(route, params, placement);
        const raw = await Promise.race([pending, timeoutPromise]);
        try {
            result = JSON.parse(JSON.stringify(raw));
        } catch (error) {
            logger.error(
                { ...logContext, typeId: type.id, error: error instanceof Error ? error.message : String(error) },
                'Widget returned non-serializable data'
            );
        }
    } catch (error) {
        logger.error(
            { ...logContext, typeId: type.id, error: error instanceof Error ? error.message : String(error) },
            'Widget data fetch failed'
        );
    } finally {
        clearTimeout(timerId);
    }
    return result;
}
