/**
 * @fileoverview One step of a CMS page's breadcrumb trail between the home
 * page and the page itself.
 *
 * The pages module works these steps out from its page structure, which links
 * pages to roots by page id, so the trail does not depend on the page's
 * address. The site's page route adds the home step in front and the page
 * behind, translates the labels, and makes the links absolute.
 */

/**
 * A step between the home page and a CMS page, as the backend sends it.
 */
export interface IPageTrailStep {
    /** The step's English name, such as `Articles`. */
    label: string;

    /** The step's root-relative address without a language prefix, such as `/articles`. */
    url: string;
}
