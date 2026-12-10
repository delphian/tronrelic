/**
 * @fileoverview Decides whether a plugin page can still describe itself to a
 * search engine when its `serverMetadataFetcher` throws.
 *
 * The catch-all route falls back to a page's static SEO fields when the
 * fetcher fails. Those fields produce a full `<head>`, including the page's own
 * canonical link, only when both a title and a description are declared.
 * Without them the page would go out with the home page's title and
 * description and no canonical, so the route answers with a server error
 * instead. Kept pure, with no Next.js imports, so the rule can be unit tested
 * without a request.
 */

import type { IPluginPageDeclaration } from '@/types';

/**
 * Report whether a page declares the static title and description the route
 * needs to build its own metadata without the fetcher.
 *
 * This is the same test the catch-all route uses to choose `buildMetadata`
 * over the fields-only path, so a page that passes it gets its own canonical
 * link and never inherits the home page's description.
 *
 * @param declaration - The page's static SEO fields from its `pages.ts`
 *   declaration, which the route falls back to when the fetcher throws.
 * @returns True when both fields are non-empty, so serving the page with its
 *   static metadata is safe; false when the route must not serve it.
 */
export function hasStaticMetadataFallback(declaration: Pick<IPluginPageDeclaration, 'title' | 'description'>): boolean {
    return Boolean(declaration.title && declaration.description);
}
