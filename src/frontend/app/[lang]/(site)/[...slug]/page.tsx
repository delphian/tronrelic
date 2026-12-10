import { notFound, redirect } from 'next/navigation';
import type { Metadata } from 'next';
import type { IPageStructureLanding, IPluginPageDeclaration, IPluginPageMetadata } from '@/types';
import { cache } from 'react';
import { PluginPageWithZones } from '../../../../components/PluginPageWithZones';
import { CorePageZones } from '../../../../components/widgets';
import { CATEGORY_MENU_NAMESPACE, CategoryLandingPage, fetchMenuCategory } from '../../../../modules/menu/server';
import type { IMenuCategory } from '../../../../modules/menu/server';
import { CmsPageArticle, PageStructureLanding } from '../../../../modules/pages/server';
import {
    fetchPageStructureLanding,
    fetchPublicPageMetadata,
    fetchPublicPageRender,
    resolvePageBreadcrumbs
} from '../../../../modules/pages/server';
import { getServerSideApiUrlWithPath } from '../../../../lib/api-url';
import { buildMetadata, localizedAbsoluteUrl, toOpenGraphLocale } from '../../../../lib/seo';
import { localizeHref, localizeHtmlLinks, localizePath, serializeInlineJson } from '@/types';
import { fetchLocalizationSeed, getServerTranslator, resolveMetadataLanguage } from '../../../../modules/localization/server';
import { menuTranslationKey } from '../../../../modules/menu/lib/menuTranslationKey';
import { resolveLandingSearchTitle } from '../../../../modules/menu/lib/resolveLandingSearchTitle';
import { getServerConfig } from '../../../../lib/serverConfig';
import { getEnabledPluginPageConfig } from '../../../../lib/serverPluginRegistry';
import { runPluginServerDataFetcher } from '../../../../lib/runPluginServerDataFetcher';
import { buildServerDataContext } from '../../../../lib/buildServerDataContext';
import { resolvePluginRedirectPath } from '../../../../lib/resolvePluginRedirectPath';
import { hasStaticMetadataFallback } from '../../../../lib/hasStaticMetadataFallback';

/**
 * Dynamic route params.
 */
interface IPageParams {
    /** Language segment the middleware routed to; the slug never includes it. */
    lang: string;
    slug: string[];
}

/**
 * Discriminated result from resolving a slug to a page type.
 *
 * The catch-all route must determine which system owns a given URL:
 * custom CMS pages, plugin pages, page structure landing pages, menu
 * category pages, or nothing.
 * This union type captures that result so both generateMetadata() and
 * the page component resolve the slug exactly once per request via
 * React.cache().
 */
type ISlugResolution =
    | { type: 'custom' }
    | { type: 'plugin'; config: NonNullable<Awaited<ReturnType<typeof getEnabledPluginPageConfig>>> }
    | { type: 'landing'; data: IPageStructureLanding }
    | { type: 'category'; data: IMenuCategory }
    | { type: 'notFound' };

/**
 * Resolve a slug to its owning page system.
 *
 * Checks in priority order: custom CMS pages, enabled plugin pages, landing
 * pages of the page structure, menu category pages. Wrapped with
 * React.cache() so generateMetadata() and the page component share the same
 * result within a single render pass without duplicating API calls.
 *
 * A landing page comes before a menu category so a root the pages module
 * serves, such as `/articles`, replaces the menu's card grid at the same
 * address. It is language-specific: a root with no page served in the
 * requested language has no landing page in it, and the URL falls through to
 * the menu category, which is what served it before.
 *
 * @param slug - URL path to resolve (e.g., '/tools', '/plugins/whale-alerts')
 * @param lang - The request's `[lang]` route parameter, which decides which
 *   pages a landing page lists
 * @returns Discriminated result indicating which system owns the slug
 */
const resolveSlug = cache(async (slug: string, lang: string): Promise<ISlugResolution> => {
    const apiUrl = getServerSideApiUrlWithPath();

    // 1. Custom CMS page
    try {
        const response = await fetch(`${apiUrl}/pages/${encodeURIComponent(slug)}`, {
            next: { revalidate: 60 }
        });
        if (response.ok) {
            return { type: 'custom' };
        }
    } catch {
        // Not a custom page — continue
    }

    // 2. Enabled plugin page
    const pluginPage = await getEnabledPluginPageConfig(slug);
    if (pluginPage) {
        return { type: 'plugin', config: pluginPage };
    }

    // 3. Landing page of a root of the page structure
    const landing = await fetchPageStructureLanding(slug, lang);
    if (landing) {
        return { type: 'landing', data: landing };
    }

    // 4. Menu category page
    const category = await fetchMenuCategory(slug);
    if (category) {
        return { type: 'category', data: category };
    }

    return { type: 'notFound' };
});

/**
 * Outcome of running a plugin page's optional serverMetadataFetcher.
 *
 * 'none' — the page declares no fetcher; static IPageConfig fields apply.
 * 'error' — the fetcher threw (transient backend failure). The static fields
 * apply when they hold a title and a description; otherwise the request fails
 * with HTTP 500 (see failWithoutMetadataFallback). Either way a brief outage
 * never serves a 404, or the home page's metadata, to crawlers.
 * null — the fetcher authoritatively reported the resource absent; the route
 * emits noindex metadata and the body renders a 404.
 */
type IMetadataFetchOutcome = IPluginPageMetadata | null | 'none' | 'error';

/**
 * Stop the request with a server error when a plugin page's metadata fetch
 * failed and its static fields cannot describe the page instead.
 *
 * Serving the page anyway would send the home page's title and description
 * with no canonical link, which tells a search engine the URL is a copy of the
 * home page, and a wildcard page's body usually has no data to show either. An
 * error thrown before the response starts streaming becomes HTTP 500, the same
 * way `notFound()` in this route becomes a 404, and a crawler retries a 5xx
 * later while keeping the version it already indexed. Nothing above this route
 * renders a Suspense fallback, which is what keeps the status unsent here; a
 * `loading.tsx` added above it would turn this 500 into a 200 error page.
 *
 * @param outcome - The page's cached metadata fetch result; only 'error' can
 *   fail the request.
 * @param declaration - The page's static fields, checked for the title and
 *   description the route needs to build metadata without the fetcher.
 * @param slug - The requested path, named in the error so the server log
 *   shows which page failed.
 */
function failWithoutMetadataFallback(
    outcome: IMetadataFetchOutcome,
    declaration: Pick<IPluginPageDeclaration, 'title' | 'description'>,
    slug: string
): void {
    if (outcome === 'error' && !hasStaticMetadataFallback(declaration)) {
        throw new Error(`[catch-all] Cannot describe ${slug}: its serverMetadataFetcher failed and the page declares no static title and description`);
    }
}

/**
 * Run the resolved plugin page's serverMetadataFetcher exactly once per request.
 *
 * Wildcard plugin pages (e.g. '/blog/*') compute their SEO metadata per URL,
 * and both generateMetadata() and the page body need the outcome — the head
 * for <title>/OG tags, the body to 404 when the fetcher says the resource
 * doesn't exist. React.cache() shares the single invocation between them,
 * mirroring how resolveSlug() is shared.
 *
 * A `redirect` the fetcher returns is checked here, once per request, so an
 * unsafe target is logged a single time and both callers see only a redirect
 * they may follow.
 *
 * @param slug - The requested URL path, passed to the fetcher as ctx.path
 * @param lang - The request's `[lang]` route parameter, which sets the
 *   language of the fetcher's ctx.translator so a translated page gets a
 *   translated title, description, and structured data
 * @returns The fetched metadata, null (authoritative not-found), 'none'
 *   (no fetcher declared), or 'error' (fetcher threw; use the static fields,
 *   or fail the request when they cannot describe the page)
 */
const runServerMetadataFetcher = cache(async (slug: string, lang: string): Promise<IMetadataFetchOutcome> => {
    const resolution = await resolveSlug(slug, lang);
    let outcome: IMetadataFetchOutcome = 'none';
    if (resolution.type === 'plugin' && resolution.config.serverMetadataFetcher) {
        try {
            const ctx = await buildServerDataContext(resolution.config.pluginId, slug, lang);
            outcome = await resolution.config.serverMetadataFetcher(ctx);
        } catch (error) {
            console.error(`[catch-all] serverMetadataFetcher failed for ${slug}:`, error);
            outcome = 'error';
        }
    }
    if (outcome && typeof outcome === 'object' && outcome.redirect !== undefined) {
        const target = resolvePluginRedirectPath(outcome.redirect, slug);
        if (target === null) {
            console.error(`[catch-all] Ignored redirect from ${slug} to ${JSON.stringify(outcome.redirect)}: not a different path on this site`);
        }
        outcome = { ...outcome, redirect: target ?? undefined };
    }
    return outcome;
});

/**
 * Generate metadata for the page.
 *
 * Uses resolveSlug() to determine which system owns the URL, then builds
 * metadata accordingly. The resolution result is cached per request so the
 * page component reuses it without re-fetching.
 *
 * @param params - Next.js route params containing slug array (Promise in Next.js 15+)
 * @returns Metadata object for Next.js
 */
export async function generateMetadata({ params }: { params: Promise<IPageParams> }): Promise<Metadata> {
    const resolvedParams = await params;
    const slug = '/' + resolvedParams.slug.join('/');
    const [resolution, language] = await Promise.all([
        resolveSlug(slug, resolvedParams.lang),
        resolveMetadataLanguage(params)
    ]);

    if (resolution.type === 'custom') {
        try {
            const data = await fetchPublicPageMetadata(slug, language);

            if (!data) {
                return {};
            }

            const { page } = data;
            const { siteUrl } = await getServerConfig();

            // The shared helper sets the page's own canonical URL. Without it
            // the page inherits the root layout's canonical, which names the
            // homepage, and search engines then drop the page as a duplicate
            // of it. The canonical uses the page's current slug, because a
            // request for a renamed page's old slug is redirected to it.
            return buildMetadata({
                siteUrl,
                language,
                title: page.title,
                description: page.description,
                path: page.slug,
                image: page.ogImage,
                keywords: page.keywords
            });
        } catch (error) {
            console.error('Failed to fetch page metadata:', error);
            return {};
        }
    }

    if (resolution.type === 'plugin') {
        const pluginPage = resolution.config;
        const { siteUrl } = await getServerConfig();
        let metadata: Metadata;

        // Dynamic metadata for wildcard pages: a serverMetadataFetcher
        // computes per-URL SEO fields (a specific blog post's title, not the
        // page config's generic one). An authoritative not-found emits
        // noindex here and 404s in the body below; a thrown fetcher error
        // ('error') falls back to the static fields so a transient backend
        // outage never serves 404s to crawlers.
        const fetched = await runServerMetadataFetcher(slug, resolvedParams.lang);
        if (fetched === null) {
            return { robots: { index: false, follow: false } };
        }
        // The body redirects before anything renders, so this response never
        // carries a head worth describing.
        if (typeof fetched === 'object' && fetched.redirect) {
            return {};
        }
        // A page with no static fields to fall back on fails here rather than
        // borrowing the home page's metadata. The body makes the same call,
        // and that call is the one that sets the status for most clients,
        // Googlebot included, because their metadata streams after the body.
        failWithoutMetadataFallback(fetched, pluginPage, slug);
        const dynamic: IPluginPageMetadata = fetched === 'none' || fetched === 'error' ? {} : fetched;

        // Effective SEO fields: dynamic values win over static declarations,
        // field by field, so a fetcher may override only the title while the
        // static ogImage still applies.
        const seo = {
            title: dynamic.title ?? pluginPage.title,
            description: dynamic.description ?? pluginPage.description,
            keywords: dynamic.keywords ?? pluginPage.keywords,
            ogImage: dynamic.ogImage ?? pluginPage.ogImage,
            // Dimensions travel with the image they describe: taking width from
            // the dynamic fetcher while the URL fell back to the static config
            // would advertise one image's size for another's bytes.
            ...(dynamic.ogImage
                ? { ogImageWidth: dynamic.ogImageWidth, ogImageHeight: dynamic.ogImageHeight }
                : { ogImageWidth: pluginPage.ogImageWidth, ogImageHeight: pluginPage.ogImageHeight }),
            ogType: dynamic.ogType ?? pluginPage.ogType,
            canonical: dynamic.canonical ?? pluginPage.canonical,
            publishedTime: dynamic.publishedTime ?? pluginPage.publishedTime,
            modifiedTime: dynamic.modifiedTime ?? pluginPage.modifiedTime,
            noindex: dynamic.noindex ?? pluginPage.noindex
        };

        // When both title and description are present, emit the full SEO
        // bundle via the shared buildMetadata helper (canonical, openGraph,
        // twitter card, keywords). For pages that declare only a subset of
        // fields, fall through to a fields-only path that emits whatever
        // was actually declared. Either way, noindex is honored below
        // independently of which other fields are present.
        if (seo.title && seo.description) {
            metadata = buildMetadata({
                siteUrl,
                language,
                title: seo.title,
                description: seo.description,
                path: slug,
                image: seo.ogImage,
                imageWidth: seo.ogImageWidth,
                imageHeight: seo.ogImageHeight,
                type: seo.ogType,
                publishedTime: seo.publishedTime,
                modifiedTime: seo.modifiedTime,
                keywords: seo.keywords,
                canonical: seo.canonical
            });
        } else {
            metadata = {};
            if (seo.title) {
                metadata.title = seo.title;
            }
            if (seo.description) {
                metadata.description = seo.description;
            }
            if (seo.keywords) {
                metadata.keywords = seo.keywords;
            }
            // Resolve relative canonical paths against siteUrl so the rendered
            // <link rel="canonical"> and og:url are always absolute, carrying
            // the language prefix on a translated page.
            const canonicalUrl = seo.canonical
                ? localizedAbsoluteUrl(siteUrl, seo.canonical, language)
                : undefined;
            if (canonicalUrl) {
                metadata.alternates = { canonical: canonicalUrl };
            }
            // Build openGraph only when at least one OG-relevant field is
            // present, so we don't synthesize an empty default OG block for
            // pages that explicitly opted out by omitting all SEO fields.
            if (seo.title || seo.description || seo.ogImage || seo.ogType) {
                const ogLocale = toOpenGraphLocale(language);
                metadata.openGraph = {
                    type: seo.ogType ?? 'website',
                    // Mirror buildMetadata: this openGraph replaces the
                    // layout's, so the locale has to be set here too.
                    ...(ogLocale ? { locale: ogLocale } : {}),
                    ...(seo.title ? { title: seo.title } : {}),
                    ...(seo.description ? { description: seo.description } : {}),
                    ...(canonicalUrl ? { url: canonicalUrl } : {}),
                    // Dimensions only when the page declared both. Stating a size
                    // the file does not have breaks card layout on crawlers that
                    // trust the tags over the bytes, so an undeclared image ships
                    // its URL alone and the crawler measures it. Mirrors buildMetadata.
                    ...(seo.ogImage
                        ? {
                            images: [{
                                url: seo.ogImage,
                                ...(seo.ogImageWidth && seo.ogImageHeight
                                    ? { width: seo.ogImageWidth, height: seo.ogImageHeight }
                                    : {}),
                                alt: seo.title ?? 'TronRelic'
                            }]
                        }
                        : {}),
                    // Mirror buildMetadata: emit article timestamps whenever
                    // present. Next renders article:published_time/modified_time
                    // only under type:'article', so the ungated spread is
                    // harmless and keeps both metadata paths consistent.
                    ...(seo.publishedTime ? { publishedTime: seo.publishedTime } : {}),
                    ...(seo.modifiedTime ? { modifiedTime: seo.modifiedTime } : {})
                };
            }
        }

        // noindex applies independently of which other fields are present —
        // admin pages frequently set noindex without bothering to populate
        // crawler-friendly title/description copy.
        if (seo.noindex) {
            metadata.robots = { index: false, follow: false };
        }

        return metadata;
    }

    if (resolution.type === 'landing') {
        const landing = resolution.data;
        const [{ siteUrl }, translator] = await Promise.all([getServerConfig(), getServerTranslator(params)]);
        const { t } = translator;
        // Same keys the page body uses, which are the menu's keys for this
        // address, so the label in the title is the heading shown.
        const keyNode = { url: landing.url, label: landing.label };
        const label = t(menuTranslationKey(CATEGORY_MENU_NAMESPACE, keyNode), landing.label);
        const title = resolveLandingSearchTitle({
            translator,
            namespace: CATEGORY_MENU_NAMESPACE,
            keyNode,
            translatedLabel: label,
            seoTitle: landing.seoTitle
        });
        // A landing page is indexable and listed in the sitemap, so it always
        // gets its own canonical. A root saved without a description falls
        // back to a generic one rather than inheriting the home page's.
        const description = landing.description
            ? t(menuTranslationKey(CATEGORY_MENU_NAMESPACE, keyNode, 'description'), landing.description)
            : t('category.meta.fallbackDescription', 'Browse {title} on TronRelic.', { title: label });

        return buildMetadata({
            siteUrl,
            language,
            title,
            description,
            path: landing.url
        });
    }

    if (resolution.type === 'category') {
        const category = resolution.data;
        if (!category.node.label) {
            return {};
        }
        const [{ siteUrl }, translator] = await Promise.all([getServerConfig(), getServerTranslator(params)]);
        const { t } = translator;
        // Same keys the page body uses, so a translated landing page sends
        // search engines the translated label and description it displays.
        const keyNode = { url: category.node.url ?? slug, label: category.node.label };
        const label = t(menuTranslationKey(CATEGORY_MENU_NAMESPACE, keyNode), category.node.label);
        const title = resolveLandingSearchTitle({
            translator,
            namespace: CATEGORY_MENU_NAMESPACE,
            keyNode,
            translatedLabel: label,
            seoTitle: category.node.seoTitle
        });
        // A landing page is indexable and listed in the sitemap, so it always
        // gets its own canonical. A menu node saved without a description
        // falls back to a generic one rather than inheriting the home page's.
        const description = category.node.description
            ? t(menuTranslationKey(CATEGORY_MENU_NAMESPACE, keyNode, 'description'), category.node.description)
            : t('category.meta.fallbackDescription', 'Browse {title} on TronRelic.', { title: label });

        return buildMetadata({
            siteUrl,
            language,
            title,
            description,
            path: slug
        });
    }

    return {};
}

/**
 * Unified catch-all route handler.
 *
 * Uses resolveSlug() to determine which system owns the URL, then renders
 * the appropriate page. The resolution result is shared with generateMetadata()
 * via React.cache() so no duplicate API calls occur.
 *
 * @param params - Next.js route params containing slug array (Promise in Next.js 15+)
 * @returns Rendered page content
 */
export default async function UnifiedPage({ params }: { params: Promise<IPageParams> }) {
    const resolvedParams = await params;
    const slug = '/' + resolvedParams.slug.join('/');
    const resolution = await resolveSlug(slug, resolvedParams.lang);

    // Custom CMS page — render server-side with its structured data. A
    // translated request gets the page's translation into that language, or a
    // 404 when the page has no published translation into it.
    if (resolution.type === 'custom') {
        const language = await resolveMetadataLanguage(params);

        // Fetch rendered HTML and page metadata in parallel
        const [renderData, pageData, { siteUrl }, { t }, { config }] = await Promise.all([
            fetchPublicPageRender(slug, language),
            fetchPublicPageMetadata(slug, language),
            getServerConfig(),
            getServerTranslator(params),
            fetchLocalizationSeed(resolvedParams.lang)
        ]);

        if (!renderData) {
            notFound();
        }

        // If requested slug differs from current slug, redirect to current
        // slug, staying in the language the visitor asked for.
        if (renderData.requestedSlug !== renderData.currentSlug) {
            redirect(localizePath(renderData.currentSlug, language));
        }

        const page = pageData?.page ?? null;
        // The steps come from the page structure, which places the page by
        // its content id, so they are the same at any address the page has.
        const breadcrumbs = await resolvePageBreadcrumbs(page, pageData?.trail ?? [], language, siteUrl);
        // A translated body keeps the links its English source had, so point
        // each one at its version in this language where that is published.
        const render = { ...renderData, html: localizeHtmlLinks(renderData.html, language, config, siteUrl) };

        // CorePageZones gives a markdown page the same main-before and
        // main-after zones as a page in the (core) route group.
        return (
            <CorePageZones>
                <CmsPageArticle
                    render={render}
                    page={page}
                    breadcrumbs={breadcrumbs}
                    breadcrumbLabel={t('breadcrumbs.label', 'Breadcrumb')}
                    language={language}
                    siteUrl={siteUrl}
                />
            </CorePageZones>
        );
    }

    // Landing page of a root of the page structure — the root's pages as
    // cards, each with its page's own title and description in this language.
    if (resolution.type === 'landing') {
        const landing = resolution.data;
        const [language, { siteUrl }, { t }] = await Promise.all([
            resolveMetadataLanguage(params),
            getServerConfig(),
            getServerTranslator(params)
        ]);
        // The menu's keys for this address, so one translation covers the
        // menu link, this heading, and the breadcrumb step on each page.
        const keyNode = { url: landing.url, label: landing.label };
        const title = t(menuTranslationKey(CATEGORY_MENU_NAMESPACE, keyNode), landing.label);
        const subtitle = landing.description
            ? t(menuTranslationKey(CATEGORY_MENU_NAMESPACE, keyNode, 'description'), landing.description)
            : undefined;
        const breadcrumbs = await resolvePageBreadcrumbs({ slug: landing.url, title }, [], language, siteUrl);

        return (
            <CorePageZones>
                <PageStructureLanding
                    title={title}
                    subtitle={subtitle}
                    cards={landing.cards}
                    breadcrumbs={breadcrumbs}
                    breadcrumbLabel={t('breadcrumbs.label', 'Breadcrumb')}
                    language={language}
                    siteUrl={siteUrl}
                />
            </CorePageZones>
        );
    }

    // Menu category page — auto-generated landing page for container nodes
    if (resolution.type === 'category') {
        const [{ t }, { language, config }] = await Promise.all([
            getServerTranslator(params),
            fetchLocalizationSeed(resolvedParams.lang)
        ]);
        const node = { ...resolution.data.node, url: resolution.data.node.url ?? slug };

        /**
         * Point a card's stored link at this page's language, so a visitor on
         * a translated landing page stays in that language wherever the
         * target page is published in it.
         *
         * @param href - A child item's stored, unprefixed URL.
         */
        const localizeCardHref = (href: string): string => localizeHref(href, language, config);

        // Wrapped in the core zones so a widget placed on a category page,
        // such as the language switcher on /tools, has somewhere to render.
        return (
            <CorePageZones>
                <CategoryLandingPage
                    node={node}
                    items={resolution.data.children}
                    namespace={CATEGORY_MENU_NAMESPACE}
                    t={t}
                    localizeHref={localizeCardHref}
                />
            </CorePageZones>
        );
    }

    // No system owns this URL
    if (resolution.type !== 'plugin') {
        notFound();
    }

    const pluginPage = resolution.config;

    // Honor the serverMetadataFetcher's not-found verdict in the body too:
    // generateMetadata already emitted noindex for this case, and rendering
    // the component anyway would show a broken page at a URL crawlers were
    // just told not to index. A fetcher error ('error') renders normally when
    // the static fields can describe the page, and the component's own data
    // fetch decides what to show; without them the request fails with a 500.
    const fetchedMetadata = await runServerMetadataFetcher(slug, resolvedParams.lang);
    if (fetchedMetadata === null) {
        notFound();
    }
    failWithoutMetadataFallback(fetchedMetadata, pluginPage, slug);

    // The resource moved: send the visitor to its current path, in the
    // language they asked for, before the data fetcher runs. Temporary, like
    // a renamed CMS page above, so renaming back cannot strand visitors whose
    // browser cached the first move.
    if (typeof fetchedMetadata === 'object' && fetchedMetadata.redirect) {
        redirect(localizePath(fetchedMetadata.redirect, await resolveMetadataLanguage(params)));
    }

    // Dynamic structured data (per-URL, e.g. a BlogPosting for one post)
    // beats the static page-config declaration when both exist.
    const dynamicStructuredData =
        fetchedMetadata !== 'none' && fetchedMetadata !== 'error'
            ? fetchedMetadata.structuredData ?? null
            : null;
    const pluginStructuredData = dynamicStructuredData ?? pluginPage.structuredData ?? null;

    // The plugin's body content arrives in the initial HTML so crawlers see it
    // without executing JavaScript, and the client component initializes its
    // state from the same data after hydration.
    const initialData = await runPluginServerDataFetcher(pluginPage, slug, resolvedParams.lang);

    // PluginPageWithZones wraps with widget zones for cross-plugin content injection.
    // The structured data JSON is escaped so any string value containing
    // '</script>' (or any '<') can't break out of the script tag and become an
    // injection vector. serializeInlineJson in @/types does the escaping.
    const pluginStructuredDataJson = pluginStructuredData
        ? serializeInlineJson(pluginStructuredData)
        : null;

    return (
        <>
            {pluginStructuredDataJson && (
                <script
                    type="application/ld+json"
                    dangerouslySetInnerHTML={{ __html: pluginStructuredDataJson }}
                />
            )}
            <PluginPageWithZones slug={slug} pluginId={pluginPage.pluginId} pagePath={pluginPage.path} initialData={initialData} />
        </>
    );
}
