/**
 * @fileoverview Countries the sanctions list starts with on a new deployment.
 */

/**
 * The countries under a comprehensive US embargo administered by the
 * Treasury's Office of Foreign Assets Control (OFAC): Cuba, Iran, and North
 * Korea. These seed the list until an administrator saves their own on
 * `/system/sanctions`; after that the saved list is used as-is.
 *
 * Syria is not included, because OFAC ended its Syria sanctions program on
 * 1 July 2025 (Executive Order 14312). Add it, or anything else, from the
 * admin page if the deployment's own legal advice says to.
 */
export const DEFAULT_SANCTIONED_COUNTRIES: readonly string[] = ['CU', 'IR', 'KP'];
