/**
 * @fileoverview Builds the request for one page of the Content tab's list.
 *
 * The backend judges a status filter against one language and refuses a
 * filter with no language, so the query falls back to every item when no
 * language is chosen. A language is sent only with a filter, because the
 * backend ignores it otherwise.
 */

import type { ContentTranslationFilter, IContentTranslationItemQuery } from '@/types';
import { MAX_CONTENT_TRANSLATION_PAGE_SIZE } from '@/types';

/**
 * Turn the tab's controls into the item query the backend accepts.
 *
 * @param typeId - The content type chosen in the type picker.
 * @param language - The language chosen in the language picker, or an empty
 *   string when none is configured.
 * @param status - The status filter as the picker shows it.
 * @param page - The page to show, counting from 1.
 * @param pageSize - Items per page; capped at `MAX_CONTENT_TRANSLATION_PAGE_SIZE`.
 * @returns The query for `getTranslationItems`.
 */
export function buildContentItemQuery(
    typeId: string,
    language: string,
    status: ContentTranslationFilter,
    page: number,
    pageSize: number
): IContentTranslationItemQuery {
    const limit = Math.max(1, Math.min(pageSize, MAX_CONTENT_TRANSLATION_PAGE_SIZE));
    const effectiveStatus: ContentTranslationFilter = language === '' ? 'all' : status;
    const query: IContentTranslationItemQuery = {
        typeId,
        status: effectiveStatus,
        limit,
        offset: (Math.max(1, page) - 1) * limit
    };
    if (effectiveStatus !== 'all') {
        query.language = language;
    }

    return query;
}
