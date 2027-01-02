/**
 * @fileoverview Admin API client for content translations.
 *
 * Thin fetch wrappers over `/api/admin/content/*`, the core routes that manage
 * translations for every translatable content type. Same-origin calls carry
 * the Better Auth session cookie, which the backend's `requireAdmin`
 * middleware reads, so there is no token handling here. Every function throws
 * on a non-2xx response with the server's message, so the caller can show it.
 */

import type {
    IContentTranslation,
    IContentTranslationItemPage,
    IContentTranslationItemQuery,
    IContentTranslationOverview,
    IContentTranslationProgress,
    IContentTranslationSettings,
    IContentTranslationStatus,
    IContentTranslationSuggestionJob,
    IContentTranslationWrite,
    ITranslatableContentTypeSummary
} from '@/types';

/** Base path for every content admin endpoint. */
const BASE = '/api/admin/content';

/**
 * Send one request and parse the reply, throwing the server's message on a
 * non-2xx status.
 *
 * @param method - HTTP method.
 * @param path - Path below `/api/admin/content`.
 * @param what - A short verb phrase naming the action, for the fallback message.
 * @param body - JSON body, when the request has one.
 * @returns The parsed reply, or undefined for a 204.
 */
async function send<T>(method: string, path: string, what: string, body?: unknown): Promise<T> {
    const response = await fetch(`${BASE}${path}`, {
        method,
        headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body)
    });
    if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.message || data.error || `Failed to ${what} (HTTP ${response.status})`);
    }

    return (response.status === 204 ? undefined : await response.json()) as T;
}

/** Build the path of one item's translations, relative to `/api/admin/content`. */
function itemPath(typeId: string, id: string): string {
    return `/${encodeURIComponent(typeId)}/${encodeURIComponent(id)}/translations`;
}

/**
 * Load an item's English source and every translation of it.
 *
 * @param typeId - The managed content type.
 * @param id - Core content id of the item.
 * @returns The source and the translations.
 */
export async function getTranslationOverview(typeId: string, id: string): Promise<IContentTranslationOverview> {
    return send<IContentTranslationOverview>('GET', itemPath(typeId, id), 'load translations');
}

/**
 * Summarize the translations of the items in an admin list.
 *
 * @param typeId - The managed content type.
 * @param ids - Core content ids of the listed items.
 * @returns Each translated item's statuses, keyed by content id; items with
 *   no translations are absent.
 */
export async function getTranslationStatuses(
    typeId: string,
    ids: ReadonlyArray<string>
): Promise<Record<string, IContentTranslationStatus[]>> {
    let statuses: Record<string, IContentTranslationStatus[]> = {};
    if (ids.length > 0) {
        const query = new URLSearchParams({ ids: ids.join(',') });
        const body = await send<{ statuses: Record<string, IContentTranslationStatus[]> }>(
            'GET',
            `/${encodeURIComponent(typeId)}/translation-status?${query.toString()}`,
            'load translation status'
        );
        statuses = body.statuses;
    }

    return statuses;
}

/**
 * List every translatable content type, core's and plugins' alike, so the
 * localization page can offer translation of each one without knowing in
 * advance which types exist.
 *
 * @returns Each type's id, label, and item count.
 */
export async function getTranslatableTypes(): Promise<ITranslatableContentTypeSummary[]> {
    const body = await send<{ types: ITranslatableContentTypeSummary[] }>(
        'GET',
        '/translatable-types',
        'load translatable content types'
    );

    return body.types;
}

/**
 * Count how far each language has got across every translatable content
 * item, so the localization page's Languages tab can show content beside the
 * interface text counts.
 *
 * @param languages - Language codes to count. An empty list sends no request.
 * @returns One entry per language the server counted.
 */
export async function getTranslationProgress(languages: ReadonlyArray<string>): Promise<IContentTranslationProgress[]> {
    let progress: IContentTranslationProgress[] = [];
    if (languages.length > 0) {
        const query = new URLSearchParams({ languages: languages.join(',') });
        const body = await send<{ progress: IContentTranslationProgress[] }>(
            'GET',
            `/translation-progress?${query.toString()}`,
            'load content translation progress'
        );
        progress = body.progress;
    }

    return progress;
}

/**
 * Load one page of a translatable type's items, optionally narrowed to the
 * items in one translation state for one language, so an operator can work
 * through what a language still lacks.
 *
 * @param query - The type, the optional language and status filter, and the
 *   page window. Fields left out are not sent, so the server's defaults apply.
 * @returns The items on the page and the total the filter matched.
 */
export async function getTranslationItems(query: IContentTranslationItemQuery): Promise<IContentTranslationItemPage> {
    const params = new URLSearchParams();
    if (query.language) {
        params.set('language', query.language);
    }
    if (query.status) {
        params.set('status', query.status);
    }
    if (query.limit !== undefined) {
        params.set('limit', String(query.limit));
    }
    if (query.offset !== undefined) {
        params.set('offset', String(query.offset));
    }
    const search = params.toString();

    return send<IContentTranslationItemPage>(
        'GET',
        `/${encodeURIComponent(query.typeId)}/translation-items${search ? `?${search}` : ''}`,
        'load translatable items'
    );
}

/**
 * Create or replace one translation.
 *
 * @param typeId - The managed content type.
 * @param id - Core content id of the item.
 * @param language - Language code of the translation.
 * @param input - The translated values and the published switch.
 * @returns The saved translation.
 */
export async function saveTranslation(
    typeId: string,
    id: string,
    language: string,
    input: IContentTranslationWrite
): Promise<IContentTranslation> {
    const body = await send<{ translation: IContentTranslation }>(
        'PUT',
        `${itemPath(typeId, id)}/${encodeURIComponent(language)}`,
        'save translation',
        input
    );

    return body.translation;
}

/**
 * Soft-delete one translation.
 *
 * @param typeId - The managed content type.
 * @param id - Core content id of the item.
 * @param language - Language code of the translation.
 */
export async function deleteTranslation(typeId: string, id: string, language: string): Promise<void> {
    await send<void>('DELETE', `${itemPath(typeId, id)}/${encodeURIComponent(language)}`, 'delete translation');

    return;
}

/**
 * Restore one soft-deleted translation.
 *
 * @param typeId - The managed content type.
 * @param id - Core content id of the item.
 * @param language - Language code of the translation.
 * @returns The restored translation.
 */
export async function restoreTranslation(typeId: string, id: string, language: string): Promise<IContentTranslation> {
    const body = await send<{ translation: IContentTranslation }>(
        'POST',
        `${itemPath(typeId, id)}/${encodeURIComponent(language)}/restore`,
        'restore translation'
    );

    return body.translation;
}

/**
 * Start an AI translation in the background. The reply arrives before the model
 * answers, so follow the returned job with `followSuggestionJob`. No
 * translation is saved.
 *
 * @param typeId - The managed content type.
 * @param id - Core content id of the item.
 * @param language - Target language code.
 * @param reuse - Accept a finished suggestion nobody has used yet, when it
 *   still matches the English, rather than paying for a new one.
 * @returns The job, which may be one already running.
 */
export async function startTranslationSuggestion(
    typeId: string,
    id: string,
    language: string,
    reuse: boolean
): Promise<IContentTranslationSuggestionJob> {
    const body = await send<{ job: IContentTranslationSuggestionJob }>(
        'POST',
        `${itemPath(typeId, id)}/${encodeURIComponent(language)}/suggest`,
        'suggest a translation',
        { reuse }
    );

    return body.job;
}

/**
 * Read the latest AI translation job for an item and language.
 *
 * @param typeId - The managed content type.
 * @param id - Core content id of the item.
 * @param language - Target language code.
 * @returns The job, or null when there is none.
 */
export async function getTranslationSuggestion(
    typeId: string,
    id: string,
    language: string
): Promise<IContentTranslationSuggestionJob | null> {
    const body = await send<{ job: IContentTranslationSuggestionJob | null }>(
        'GET',
        `${itemPath(typeId, id)}/${encodeURIComponent(language)}/suggest`,
        'check the translation'
    );

    return body.job;
}

/**
 * Read the AI settings for translation suggestions.
 *
 * @returns The settings.
 */
export async function getTranslationSettings(): Promise<IContentTranslationSettings> {
    const body = await send<{ settings: IContentTranslationSettings }>('GET', '/translation-settings', 'load translation settings');

    return body.settings;
}

/**
 * Change the AI settings for translation suggestions.
 *
 * @param updates - The fields to change.
 * @returns The settings after the change.
 */
export async function updateTranslationSettings(
    updates: Partial<Omit<IContentTranslationSettings, 'updatedAt'>>
): Promise<IContentTranslationSettings> {
    const body = await send<{ settings: IContentTranslationSettings }>(
        'PATCH',
        '/translation-settings',
        'save translation settings',
        updates
    );

    return body.settings;
}
