/**
 * @fileoverview The landing page of a root of the page structure, such as
 * `/articles`.
 *
 * The pages module serves this page for every root that asks for one. It
 * lists the pages placed under the root as cards, in the order an admin set,
 * and each card shows the page's own title and description. Those arrive
 * already in the page's language, so a translated landing page needs no card
 * text of its own.
 *
 * The route works out the heading, the subtitle, and the breadcrumb trail and
 * passes them in, so this component uses no hooks, stays synchronous, and
 * renders in the component workbench.
 */

import type { IPageStructureLandingCard } from '@/types';
import { localizePath, serializeInlineJson } from '@/types';
import { Grid, Page, PageHeader, Stack } from '../../../../components/layout';
import { Breadcrumbs } from '../../../../components/ui/Breadcrumbs';
import { LinkCard } from '../../../../components/ui/LinkCard';
import { buildArticleListStructuredData } from '../../../../lib/seo';
import { buildBreadcrumbStructuredData } from '../../../../lib/buildBreadcrumbStructuredData';
import type { IPageBreadcrumb } from '../../types/IPageBreadcrumb';

/** Props for {@link PageStructureLanding}. */
interface IPageStructureLandingProps {
    /** The root's name in the page's language, used as the page heading. */
    title: string;
    /** The root's description in the page's language; left out when the root has none. */
    subtitle?: string;
    /** One card per page under the root that is served in this language, in the admin's order. */
    cards: IPageStructureLandingCard[];
    /** The trail from the home page to this landing page, from `resolvePageBreadcrumbs`. */
    breadcrumbs: IPageBreadcrumb[];
    /** Accessible name of the breadcrumb navigation, in the page's language. */
    breadcrumbLabel: string;
    /** The language being rendered, so each card links the page's address in it. */
    language: string;
    /** The site's absolute base URL, which the structured data needs. */
    siteUrl: string;
}

/**
 * Render a root's landing page: its trail, its heading, and a card per page.
 *
 * Every card's page is served in the language being rendered, because the
 * backend lists only those, so each link takes the language prefix without a
 * check. The list is also written as `ItemList` structured data so a search
 * engine reads the same set of pages a visitor sees.
 *
 * @param props - The heading, subtitle, cards, trail, language, and site URL.
 * @returns The landing page inside the standard page layout.
 */
export function PageStructureLanding({
    title,
    subtitle,
    cards,
    breadcrumbs,
    breadcrumbLabel,
    language,
    siteUrl
}: IPageStructureLandingProps) {
    const links = cards.map((card) => ({ ...card, href: localizePath(card.slug, language) }));
    const breadcrumbJsonLd = buildBreadcrumbStructuredData(breadcrumbs);
    const listJsonLd = buildArticleListStructuredData(
        siteUrl,
        links.map((link) => ({ title: link.title, href: link.href, updatedAt: link.updatedAt }))
    );

    // Titles and crumb names are stored content, so each block is escaped
    // for an inline script rather than written with JSON.stringify.
    return (
        <Page>
            {breadcrumbJsonLd && (
                <script
                    type="application/ld+json"
                    dangerouslySetInnerHTML={{ __html: serializeInlineJson(breadcrumbJsonLd) }}
                />
            )}
            <script
                type="application/ld+json"
                dangerouslySetInnerHTML={{ __html: serializeInlineJson(listJsonLd) }}
            />
            <Stack gap="md">
                {breadcrumbJsonLd && <Breadcrumbs items={breadcrumbs} label={breadcrumbLabel} />}
                <PageHeader title={title} subtitle={subtitle} />
            </Stack>
            <Grid columns="responsive" gap="md">
                {links.map((link) => (
                    <LinkCard
                        key={link.slug}
                        href={link.href}
                        title={link.title}
                        description={link.description || undefined}
                    />
                ))}
            </Grid>
        </Page>
    );
}
