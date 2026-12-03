/**
 * @fileoverview MongoDB document of one root of the page structure.
 *
 * The page structure says where a CMS page sits in the site without looking
 * at the page's address. A root is a second-level starting point below the
 * home page, and a page is placed under at most one root by its core content
 * id. Placement lives here, outside the page document, because it is site
 * organization an admin sets, not page content a curator reviews.
 */

import type { ObjectId } from 'mongodb';

/**
 * One root and the pages placed under it.
 */
export interface IPageStructureRootDocument {
    /** MongoDB's own id. The module addresses a root by `rootId`. */
    _id?: ObjectId;

    /** The root's public id, a UUID issued when the root is created. Unique. */
    rootId: string;

    /** The root's name, shown as its breadcrumb step and landing page heading. */
    label: string;

    /** The root-relative address the breadcrumb step links to, such as `/articles`. Unique. */
    url: string;

    /** Text shown under the landing page heading and to search engines; empty when unset. */
    description: string;

    /**
     * The landing page's `<title>` for search engines. Absent on roots saved
     * before the field existed, and empty when unset; either way the label
     * followed by the site name is used.
     */
    seoTitle?: string;

    /**
     * True when this module serves the landing page at `url`. False when
     * another component serves that address, such as the Tools menu's
     * `/tools`, and the root only supplies the breadcrumb step.
     */
    servesLandingPage: boolean;

    /** Sort position among the roots; lower comes first. */
    order: number;

    /** Core content ids of the pages placed under the root, in landing-page order. */
    pageIds: string[];

    /** When the root was created. */
    createdAt: Date;

    /** When the root or its page list last changed. */
    updatedAt: Date;
}
