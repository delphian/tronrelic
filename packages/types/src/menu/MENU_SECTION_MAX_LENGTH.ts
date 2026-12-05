/**
 * @fileoverview Longest landing-page section heading a menu node may carry.
 *
 * `IMenuNode.section` becomes an `<h2>` and a jump link on the parent's
 * category landing page. The menu API's validator and the `/system/menu`
 * item form both read this number, so a heading the form accepts is never
 * refused by the API. A section heading is a short group name such as
 * "Safety checks", and anything longer than this is not one.
 */

/**
 * Character limit for `IMenuNode.section`, applied after trimming.
 */
export const MENU_SECTION_MAX_LENGTH = 60;
