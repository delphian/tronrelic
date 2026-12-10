/**
 * @fileoverview Barrel for the shared markdown renderer contract.
 *
 * Re-exports the service interface, its options, and the helper that reads
 * and rewrites links in the renderer's output, so the root types index
 * surfaces them with one export line each.
 */

export type { IMarkdownRendererService } from './IMarkdownRendererService.js';
export type { IMarkdownRenderOptions } from './IMarkdownRenderOptions.js';
export { rewriteAnchorHrefs } from './rewriteAnchorHrefs.js';
