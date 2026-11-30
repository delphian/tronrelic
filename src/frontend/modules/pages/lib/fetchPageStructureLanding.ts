/**
 * @fileoverview Server-side read of the landing page the pages module serves
 * for a root of the page structure.
 *
 * The catch-all route asks this to decide whether a URL is such a landing
 * page. The answer is in the requested language: its cards are the pages
 * under the root that are served in that language, with their own translated
 * titles and descriptions.
 *
 * Server-only: exposed through `modules/pages/server`.
 */

import type { IPageStructureLanding } from '@/types';
import { getServerSideApiUrlWithPath } from '../../../lib/api-url';
import type { IPageStructureLandingResponse } from '../types/IPageStructureLandingResponse';

/**
 * Fetch the landing page served at an address in one language.
 *
 * A failure of any kind yields null, as it does for the menu category lookup,
 * because the route treats "no landing page here" and "could not tell" the
 * same way: it moves on to the next kind of page that might own the URL.
 * Cached by Next.js for 60 seconds, matching the CMS page fetches, so a page
 * placed under a root appears on its landing page within a minute.
 *
 * @param url - The requested path without a language prefix, such as `/articles`.
 * @param language - The language being rendered.
 * @returns The landing page, or null when none is served there in that language.
 */
export async function fetchPageStructureLanding(url: string, language: string): Promise<IPageStructureLanding | null> {
    let landing: IPageStructureLanding | null = null;
    try {
        const query = new URLSearchParams({ url, language });
        const response = await fetch(
            `${getServerSideApiUrlWithPath()}/pages/structure/landing?${query.toString()}`,
            { next: { revalidate: 60 } }
        );
        if (response.ok) {
            const data = await response.json() as IPageStructureLandingResponse;
            landing = data.landing ?? null;
        }
    } catch {
        // No landing page, or the backend could not be reached.
    }

    return landing;
}
