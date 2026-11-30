/**
 * @fileoverview Shape of the public CMS page metadata endpoint's answer.
 */

import type { IPageTrailStep } from '@/types';

/**
 * What `GET /api/pages/:slug` returns. The endpoint sends only these fields:
 * the markdown source stays on the server, and the body arrives already
 * rendered and sanitized from the `/render` endpoint.
 */
export interface IPublicPageResponse {
    page: {
        title: string;
        slug: string;
        description?: string;
        keywords?: string[];
        ogImage?: string;
        createdAt: string;
        updatedAt: string;
    };
    /** The slug the request asked for; differs from `page.slug` when it matched an old slug. */
    requestedSlug: string;
    /**
     * The breadcrumb steps between the home page and this page, from the page
     * structure. Empty when the page is placed under no root. Optional because
     * a backend from before the page structure does not send it.
     */
    trail?: IPageTrailStep[];
}
