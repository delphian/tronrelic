/**
 * @fileoverview Shape of the page structure landing endpoint's answer.
 */

import type { IPageStructureLanding } from '@/types';

/**
 * What `GET /api/pages/structure/landing` returns when the pages module
 * serves a landing page at the requested address. The endpoint answers 404
 * when it serves none there.
 */
export interface IPageStructureLandingResponse {
    /** The root's name and description, and one card per page reachable in the requested language. */
    landing: IPageStructureLanding;
}
