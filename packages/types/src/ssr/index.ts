/**
 * @fileoverview Public types for the SSR hook surface.
 *
 * @module types/ssr
 */

export type { IHeadFragment, HeadFragmentTag } from './IHeadFragment.js';
export type { ISsrHeadContext } from './ISsrHeadContext.js';
export type { IBreadcrumbItem } from './IBreadcrumbItem.js';
export type { IStructuredDataBuilders } from './IStructuredDataBuilders.js';
export type { IWebApplicationStructuredDataInput } from './IWebApplicationStructuredDataInput.js';
export type { IArticleStructuredDataInput } from './IArticleStructuredDataInput.js';
export type { IArticleListItem } from './IArticleListItem.js';
export { serializeInlineJson } from './serializeInlineJson.js';
export { SEARCH_TITLE_LIMITS } from './SEARCH_TITLE_LIMITS.js';
