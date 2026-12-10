/**
 * @fileoverview The longest page path a page flow read accepts.
 *
 * Why it exists: traffic ingestion stores at most 500 characters of a page's
 * path, so a longer path can never match a stored row. Rejecting it up front
 * stops a read that could only come back empty and be reported as "nobody
 * viewed that page".
 */

/** Matches the 500-character cap the traffic ingestion endpoints apply to stored paths. */
export const MAX_PAGE_FLOW_PATH_LENGTH = 500;
