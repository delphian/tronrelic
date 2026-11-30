/**
 * @fileoverview Whether visitors can reach a page that is placed under a root
 * of the page structure.
 */

/**
 * The state the Structure tab shows beside a placed page.
 *
 * - `served`: visitors can reach the page, so it is listed on its root's
 *   landing page.
 * - `hidden`: the page exists but is not served, because it is a draft, is
 *   unpublished, or is waiting for review. It keeps its place and appears on
 *   the landing page once it is served.
 * - `deleted`: the page was deleted. It keeps its place in case it is
 *   restored.
 */
export type PageStructurePageStatus = 'served' | 'hidden' | 'deleted';
