/**
 * @fileoverview Renders a CMS page's body with its structured data.
 *
 * The catch-all route serves every CMS page, including tool pages such as
 * `/tools/whales` and `/tools/stake-calculator` that no route in code owns,
 * and renders each through this component.
 *
 * A page built around a required widget, such as a calculator or the whale
 * tracker, is described as a `WebApplication`; every other page as an
 * `Article`. The breadcrumb trail is worked out by the route with
 * `resolvePageBreadcrumbs` and passed in, so this component stays synchronous
 * and renders in the component workbench. The same trail is drawn above the
 * page and written as structured data, so visitors see what search engines
 * are told.
 *
 * Every page goes out with exactly one `<h1>`. A body that has none gets the
 * page's title as its heading, chosen by `resolvePageHeading`.
 *
 * It renders no widget zones of its own: the catch-all wraps it in
 * `CorePageZones`.
 */

import { listRequiredWidgetTypes, localizePath, serializeInlineJson } from '@/types';
import { Page, Stack } from '../../../../components/layout';
import { Breadcrumbs } from '../../../../components/ui/Breadcrumbs';
import { EmbeddedWidgetContent } from '../../../../components/widgets';
import { buildArticleStructuredData } from '../../../../lib/seo';
import { buildBreadcrumbStructuredData } from '../../../../lib/buildBreadcrumbStructuredData';
import { buildWebApplicationStructuredData } from '../../../../lib/buildWebApplicationStructuredData';
import { resolvePageHeading } from '../../lib/resolvePageHeading';
import type { IPageBreadcrumb } from '../../types/IPageBreadcrumb';
import type { IPublicPageRenderResponse } from '../../types/IPublicPageRenderResponse';
import type { IPublicPageResponse } from '../../types/IPublicPageResponse';
import styles from './CmsPageArticle.module.scss';

/**
 * Props for {@link CmsPageArticle}.
 */
interface ICmsPageArticleProps {
    /** The rendered body and embed data from the render endpoint. */
    render: IPublicPageRenderResponse;
    /** The page's metadata, for structured data; null when it could not be read, which leaves the structured data out. */
    page: IPublicPageResponse['page'] | null;
    /** The page's breadcrumb trail from `resolvePageBreadcrumbs`; an empty list leaves the trail and its structured data out. */
    breadcrumbs: IPageBreadcrumb[];
    /** Accessible name of the breadcrumb navigation, such as "Breadcrumb", in the page's language. */
    breadcrumbLabel: string;
    /** The language being rendered, so the structured data names the address this version is served at. */
    language: string;
    /** The site's absolute base URL. */
    siteUrl: string;
}

/**
 * Render a CMS page, with widgets embedded through ` ```widget ` blocks drawn
 * in place on the server.
 *
 * @param props - The rendered page, its metadata, its breadcrumb trail and
 *   the trail's accessible name, the language, and the site URL.
 * @returns The page body inside the standard page layout.
 */
export function CmsPageArticle({ render, page, breadcrumbs, breadcrumbLabel, language, siteUrl }: ICmsPageArticleProps) {
    // The address this version is served at, prefix included.
    const path = page ? localizePath(page.slug, language) : '';
    // A page that cannot work without a widget is that widget's tool page.
    const isToolPage = listRequiredWidgetTypes(render.html).length > 0;
    let pageJsonLd: object | null = null;
    if (page && isToolPage) {
        pageJsonLd = buildWebApplicationStructuredData({
            siteUrl,
            title: page.title,
            description: page.description,
            path,
            dateModified: page.updatedAt,
            image: page.ogImage,
            keywords: page.keywords
        });
    } else if (page) {
        pageJsonLd = buildArticleStructuredData({
            siteUrl,
            title: page.title,
            description: page.description,
            path,
            datePublished: page.createdAt,
            dateModified: page.updatedAt,
            image: page.ogImage,
            keywords: page.keywords
        });
    }
    // Null for a trail too short to say anything, which also keeps the
    // visible trail off the page: the two are shown together or not at all.
    const breadcrumbJsonLd = buildBreadcrumbStructuredData(breadcrumbs);
    // The page's one <h1> when the author wrote none in the body. The title
    // is read from the render response, so it is in the body's language and
    // is still there when the metadata request failed and `page` is null.
    const heading = resolvePageHeading(render.html, render.metadata.title);

    // The title, description, keywords, and crumb names are stored content,
    // so each block is escaped for an inline script rather than written with
    // JSON.stringify.
    return (
        <Page>
            {pageJsonLd && (
                <script
                    type="application/ld+json"
                    dangerouslySetInnerHTML={{ __html: serializeInlineJson(pageJsonLd) }}
                />
            )}
            {breadcrumbJsonLd && (
                <script
                    type="application/ld+json"
                    dangerouslySetInnerHTML={{ __html: serializeInlineJson(breadcrumbJsonLd) }}
                />
            )}
            <Stack gap="md">
                {breadcrumbJsonLd && <Breadcrumbs items={breadcrumbs} label={breadcrumbLabel} />}
                <article>
                    {/*
                      * The header carries the body's typography class, so a
                      * generated heading is styled by the same rule as one an
                      * author wrote and the two cannot drift apart.
                      */}
                    {heading && (
                        <header className={styles.content}>
                            <h1>{heading}</h1>
                        </header>
                    )}
                    <EmbeddedWidgetContent
                        className={styles.content}
                        html={render.html}
                        embeds={render.embeds}
                        route={render.currentSlug}
                        params={{ slug: render.currentSlug.replace(/^\//, '') }}
                    />
                </article>
            </Stack>
        </Page>
    );
}
