/**
 * @fileoverview Schema.org `WebApplication` structured data for a tool page.
 *
 * A CMS page built around a required widget, such as the whale tracker or a
 * calculator, is a tool a visitor uses rather than an article they read.
 * Describing it as an `Article` with a publication date misleads search
 * engines about what the page is.
 *
 * - Google shows a software-app rich result only with `aggregateRating` or
 *   `review`, which the site does not have, so this block is for accurate
 *   classification, not for a rich result.
 * - `offers` is left out, because a page's price is not something this code
 *   can know.
 */

import type { IWebApplicationStructuredDataInput } from '@/types';
import { absoluteUrl } from './seo';
import { buildPublisherReference } from './buildPublisherReference';

/**
 * What a tool page supplies to describe itself. The fields come from the types
 * package so the builder plugins receive on their server data context takes
 * exactly the same input.
 */
export interface IWebApplicationStructuredDataOptions extends IWebApplicationStructuredDataInput {
    /** Public site URL from runtime config. */
    siteUrl: string;
}

/**
 * Build the `WebApplication` block for a tool page.
 *
 * @param options - The page's title, address, dates, and optional description, image, and keywords.
 * @returns The JSON-LD object to write into the page with `serializeInlineJson`.
 */
export function buildWebApplicationStructuredData(options: IWebApplicationStructuredDataOptions) {
    const { siteUrl, title, description, path, dateModified, image, keywords } = options;

    return {
        '@context': 'https://schema.org',
        '@type': 'WebApplication',
        'name': title,
        ...(description ? { description } : {}),
        'url': absoluteUrl(siteUrl, path),
        ...(dateModified ? { dateModified } : {}),
        ...(image ? { image: absoluteUrl(siteUrl, image) } : {}),
        ...(keywords?.length ? { keywords: keywords.join(', ') } : {}),
        'publisher': buildPublisherReference(siteUrl)
    };
}
