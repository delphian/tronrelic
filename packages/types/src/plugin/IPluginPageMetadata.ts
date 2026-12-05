/**
 * The search-engine metadata a plugin page computes for one request.
 *
 * A wildcard page such as `/blog/*` renders a different resource at each
 * address, so a title fixed when the plugin registers its pages cannot
 * describe it. A page's `serverMetadataFetcher` returns this shape instead,
 * and core lays each field it sets over the page's static one.
 */

/**
 * Dynamic SEO metadata returned by a page's `serverMetadataFetcher`.
 *
 * Static `IPluginPageDeclaration` SEO fields describe a page whose content is
 * fixed at registration time. A wildcard page renders a different resource per
 * URL, so its metadata must be computed per request. This shape mirrors the
 * static fields; values returned here override the corresponding static field.
 */
export interface IPluginPageMetadata {
    /** Page title for <title>, og:title, and twitter:title. */
    title?: string;

    /** Page description for <meta description>, og:description, and twitter:description. */
    description?: string;

    /** SEO keywords for <meta name="keywords">. */
    keywords?: string[];

    /** Open Graph image URL (relative to siteUrl or absolute). */
    ogImage?: string;

    /**
     * True pixel dimensions of {@link ogImage}, supplied together or not at all.
     * Core emits `og:image:width`/`og:image:height` only when both are present —
     * see the same pair on `IPluginPageDeclaration` for why a guessed value is
     * worse than none.
     */
    ogImageWidth?: number;
    ogImageHeight?: number;

    /** Open Graph type; use 'article' for time-stamped content. */
    ogType?: 'website' | 'article';

    /**
     * ISO 8601 first-publication timestamp for `article:published_time`.
     * Only meaningful with `ogType: 'article'`; the catch-all route threads it
     * into the Open Graph article tags so time-stamped content exposes its
     * publish date to crawlers and social scrapers, not only inside JSON-LD.
     */
    publishedTime?: string;

    /**
     * ISO 8601 last-modification timestamp for `article:modified_time`.
     * Pairs with {@link publishedTime}; same article-only semantics.
     */
    modifiedTime?: string;

    /** Canonical URL override for search-engine signal consolidation. */
    canonical?: string;

    /** If true, instructs search engines not to index this page. */
    noindex?: boolean;

    /** Schema.org JSON-LD injected as a <script type="application/ld+json"> tag. */
    structuredData?: Record<string, unknown>;

    /**
     * Send the visitor to another on-site path instead of rendering this page.
     *
     * A wildcard page whose resource moved, such as a blog post whose slug
     * changed, returns the resource's current path here so links and search
     * results pointing at the old address keep working. A plugin page cannot
     * issue a redirect any other way, because the catch-all route owns the
     * response.
     *
     * Give the unprefixed English path, such as `/blog/new-slug`. Core adds
     * the language prefix of the request, so a visitor on `/zh/blog/old-slug`
     * lands on `/zh/blog/new-slug`. The redirect is temporary (HTTP 307), the
     * same as a renamed CMS page: a permanent redirect is cached by browsers
     * with no expiry, so renaming a resource back to an old address would send
     * those visitors around a loop.
     *
     * Core ignores, and logs, a value that is not a path on this site (one
     * that does not start with a single `/`) or that names the path already
     * being rendered. Every other field is ignored when this one is applied.
     */
    redirect?: string;
}
