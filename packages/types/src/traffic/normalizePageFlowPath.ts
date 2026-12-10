/**
 * @fileoverview Turn a page an operator or AI model names into the path a page
 * flow read matches against.
 *
 * Why it exists: page flow matches a stored path exactly, and traffic
 * ingestion stores paths without their query string or fragment. A value that
 * still carries either, or a full URL pasted from the address bar, would match
 * nothing. The REST route, the AI tool, and the admin panel all normalize
 * through this one function, so they accept and reject the same input.
 */

import { MAX_PAGE_FLOW_PATH_LENGTH } from './MAX_PAGE_FLOW_PATH_LENGTH.js';

/**
 * Normalize a requested page to a stored-path form.
 *
 * A full `http(s)://` URL is reduced to its path. The query string and
 * fragment are dropped, as ingestion drops them. Anything that does not then
 * start with `/`, or is longer than {@link MAX_PAGE_FLOW_PATH_LENGTH}, is
 * rejected.
 *
 * @param value - The page as supplied, such as `/resource-markets`,
 *   `/blog?page=2`, or `https://tronrelic.com/zh`.
 * @returns The path to match, or null when the value cannot name a stored path,
 *   so the caller can report the problem instead of returning an empty result.
 */
export function normalizePageFlowPath(value: unknown): string | null {
    let path: string | null = null;
    if (typeof value === 'string') {
        let candidate = value.trim();
        if (/^https?:\/\//i.test(candidate)) {
            try {
                candidate = new URL(candidate).pathname;
            } catch {
                candidate = '';
            }
        }
        const cut = candidate.search(/[?#]/);
        if (cut !== -1) {
            candidate = candidate.slice(0, cut);
        }
        if (candidate.startsWith('/') && candidate.length <= MAX_PAGE_FLOW_PATH_LENGTH) {
            path = candidate;
        }
    }
    return path;
}
