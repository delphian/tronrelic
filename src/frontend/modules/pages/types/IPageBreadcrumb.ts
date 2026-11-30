/**
 * @fileoverview One step of a CMS page's breadcrumb trail, ready to render.
 */

import type { IBreadcrumbItem } from '@/types';

/**
 * A breadcrumb step carrying both forms of its address.
 *
 * The structured data search engines read needs an absolute URL, which
 * `IBreadcrumbItem` holds. The trail drawn on the page needs a root-relative
 * link, so it stays on whatever host is serving the page, such as a preview
 * deployment whose site URL setting still names production.
 */
export interface IPageBreadcrumb extends IBreadcrumbItem {
    /** The step's root-relative link, carrying the language prefix where one applies. */
    href: string;
}
