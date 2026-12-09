/**
 * @file ITranslatableContentTypeSummary.ts
 *
 * One translatable managed content type, as the localization admin page lists
 * it. Every type that sets `translation` on its `IManagedContentType` appears,
 * whether core or a plugin registered it, so the page can offer translation of
 * every kind of content without knowing which kinds exist.
 */

/**
 * A translatable content type and how many items it holds.
 */
export interface ITranslatableContentTypeSummary {
    /** The type's namespaced id, such as `core:page` or `blog:post`. */
    typeId: string;

    /** The type's human-readable label, shown in the type picker. */
    label: string;

    /** Items of the type that are not soft-deleted, which are the items that can be translated. */
    itemCount: number;
}
