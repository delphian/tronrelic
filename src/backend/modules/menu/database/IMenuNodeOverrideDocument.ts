import { ObjectId } from 'mongodb';

/**
 * MongoDB document interface for menu node overrides.
 *
 * Stores user-customized properties for memory-only menu nodes (plugin-registered).
 * Keyed by (namespace, url) to match plugin re-registrations across restarts.
 * When a plugin registers a menu item, the service checks this collection and
 * applies any stored overrides so user customizations survive deployments.
 */
export interface IMenuNodeOverrideDocument {
    _id: ObjectId;
    namespace: string;
    url: string;
    order?: number;
    icon?: string;
    label?: string;
    description?: string;
    /**
     * Section heading on the parent's landing page. See `IMenuNode.section`.
     * An empty string is kept, because it is how an admin clears a section
     * the registering code sets.
     */
    section?: string;
    /** Landing page title for search engines. See `IMenuNode.seoTitle`. */
    seoTitle?: string;
    enabled?: boolean;
    hidden?: boolean;
    createdAt: Date;
    updatedAt: Date;
}
