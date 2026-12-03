/**
 * @fileoverview The fields an admin sets on a root of the page structure.
 */

/**
 * The editable fields of a root. Creating a root needs `label` and `url`;
 * an update sends only the fields that change.
 */
export interface IPageStructureRootInput {
    /** The root's name, shown as its breadcrumb step and as the landing page heading. */
    label: string;

    /**
     * The root-relative address the breadcrumb step links to, such as
     * `/articles`. It must be a real page: either the landing page this
     * module serves for the root, or a page another component serves there,
     * such as the Tools menu's `/tools`.
     */
    url: string;

    /** One or two sentences shown under the landing page heading and to search engines. */
    description?: string;

    /**
     * The `<title>` search engines see for the landing page, written in full.
     * An empty value uses the label followed by the site name, since the label
     * is also the heading and is usually one word.
     */
    seoTitle?: string;

    /**
     * True when the pages module serves the landing page at `url` itself,
     * listing the root's pages as cards. False when another component already
     * serves that address and the root only supplies the breadcrumb step.
     */
    servesLandingPage?: boolean;

    /** Sort position among the roots on the Structure tab; lower comes first. */
    order?: number;
}
