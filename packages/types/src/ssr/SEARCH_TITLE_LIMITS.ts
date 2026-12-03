/**
 * @fileoverview Length limits for a page title written for search engines.
 *
 * A menu node and a page structure root can each carry a title written for
 * their landing page's `<title>` tag. The backend validators and the admin
 * forms that edit those titles read the same two numbers from here, so a
 * title the form accepts is never refused by the API.
 *
 * - Google shows about 60 characters of a title before cutting it off.
 * - The hard limit leaves room for languages whose translations run longer,
 *   while still refusing text that is clearly not a title.
 */

/**
 * Title lengths an admin form checks against: `budget` is the length that
 * shows in full on a results page and drives the form's character counter,
 * and `max` is the longest title the API accepts.
 */
export const SEARCH_TITLE_LIMITS = {
    budget: 60,
    max: 120
} as const;
