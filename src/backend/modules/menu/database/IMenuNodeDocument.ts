import { ObjectId } from 'mongodb';

/**
 * MongoDB document interface for menu nodes.
 *
 * Represents the database schema for menu nodes with MongoDB-specific fields.
 * The _id field is stored as ObjectId in the database but converted to string
 * in the IMenuNode interface for framework independence.
 *
 * This interface is used with the native MongoDB driver (not Mongoose) to provide
 * direct collection access through the IDatabaseService dependency injection pattern.
 *
 * @example
 * ```typescript
 * const collection = database.getCollection<IMenuNodeDocument>('menu_nodes');
 * const nodes = await collection.find({}).toArray();
 * ```
 */
export interface IMenuNodeDocument {
    _id: ObjectId;
    namespace: string;
    label: string;
    description?: string;
    /** Section heading on the parent's landing page. See `IMenuNode.section`. */
    section?: string;
    /** Landing page title for search engines. See `IMenuNode.seoTitle`. */
    seoTitle?: string;
    url?: string;
    icon?: string;
    order: number;
    parent: ObjectId | null;
    enabled: boolean;
    /**
     * Leave the node out of rendered navigation while keeping it active.
     * See `IMenuNode.hidden` for semantics.
     */
    hidden?: boolean;
    /**
     * Required group memberships (OR-of-membership). See
     * `IMenuNode.requiresGroups` for semantics.
     */
    requiresGroups?: string[];
    /**
     * Admin-only flag, evaluated through `IUserGroupService.isAdmin`. See
     * `IMenuNode.requiresAdmin` for semantics.
     */
    requiresAdmin?: boolean;
    createdAt?: Date;
    updatedAt?: Date;
}
