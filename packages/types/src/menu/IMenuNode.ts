/**
 * Menu node interface representing a single item in the menu tree.
 *
 * Each node can be either a navigable menu item (with url/route) or a container
 * category (without url/route). Nodes support unlimited nesting depth through
 * the parent field, which references another node's ID.
 */
export interface IMenuNode {
    /**
     * Unique identifier for this menu node.
     * Generated automatically by MongoDB as ObjectId string.
     */
    _id?: string;

    /**
     * Menu namespace for isolating multiple independent menu trees.
     *
     * Namespaces allow the system to maintain separate menu hierarchies for different
     * contexts (e.g., 'main' for primary navigation, 'footer' for footer links,
     * 'admin-sidebar' for admin panel navigation, 'mobile' for mobile-specific menus).
     *
     * All nodes within a namespace form an independent tree structure. Parent-child
     * relationships are scoped to the namespace—a node cannot reference a parent in
     * a different namespace.
     *
     * Common namespace conventions:
     * - 'main' - Primary site navigation (default)
     * - 'footer' - Footer navigation links
     * - 'admin-sidebar' - Admin panel sidebar
     * - 'mobile' - Mobile-specific navigation
     * - 'user-profile' - User profile dropdown menu
     *
     * Defaults to 'main' for backward compatibility with existing single-tree behavior.
     *
     * @example
     * ```typescript
     * // Main navigation node
     * { namespace: 'main', label: 'Home', url: '/', parent: null }
     *
     * // Footer navigation node (separate tree)
     * { namespace: 'footer', label: 'Privacy Policy', url: '/privacy', parent: null }
     * ```
     */
    namespace?: string;

    /**
     * Display label for the menu item.
     * Shown in navigation UI and breadcrumbs.
     */
    label: string;

    /**
     * Optional short description of the menu item's purpose.
     * Used in auto-generated category landing pages as card subtitle text.
     */
    description?: string;

    /**
     * Heading of the section this node's card appears under on its parent's
     * category landing page.
     *
     * A landing page with many children is hard to scan as one flat grid, so
     * siblings that share the same section text are drawn together under one
     * `<h2>`, and the page offers a link to each section at the top. Sections
     * appear in the order of their lowest-ordered member, so a section's
     * position is moved by changing its members' `order`. Children with no
     * section, or an empty one, are gathered into a last section titled
     * "Other". When no child of a container has a section, its landing page
     * stays a single grid with no headings.
     *
     * The text is matched exactly after trimming, so every sibling that
     * belongs together must spell it the same way. Empty and `undefined` both
     * mean no section; an admin override stores an empty string to clear a
     * section that code sets.
     */
    section?: string;

    /**
     * Optional title search engines see for the node's category landing page.
     *
     * The label doubles as the menu text and the landing page heading, so it
     * stays short, such as "Tools", which on its own says nothing to a
     * searcher. When set, the landing page's `<title>` uses this text, as
     * written, instead of the label. When unset, the landing page's title is
     * the label followed by the site name.
     */
    seoTitle?: string;

    /**
     * Navigation URL or route path.
     * Container nodes that omit this field receive an auto-derived URL
     * based on the slugified label (e.g., label "Tools" → url "/tools").
     * Examples: '/dashboard', '/plugins/whale-alerts', 'https://external.com'
     */
    url?: string;

    /**
     * Optional icon identifier for visual representation.
     * The frontend determines how to render this (e.g., lucide-react icon name).
     * Examples: 'Home', 'Settings', 'AlertCircle'
     */
    icon?: string;

    /**
     * Sort order within the same parent level.
     * Lower numbers appear first. Items with same order are sorted by label.
     */
    order: number;

    /**
     * Parent node ID for hierarchical organization.
     * Null or undefined indicates a root-level node.
     */
    parent?: string | null;

    /**
     * Master switch for the node. A disabled node is removed from navigation
     * and also stops answering everywhere else, including its auto-generated
     * category landing page. Use `hidden` instead when the node should keep
     * working and only drop out of the menu.
     */
    enabled: boolean;

    /**
     * Remove the node from rendered navigation while keeping it active.
     *
     * Some pages need to exist without a menu entry, such as a category whose
     * landing page is linked from elsewhere. A hidden node, together with its
     * descendants, is left out of the navigation tree returned by
     * `GET /api/menu`. Everything else treats it as a normal node: its
     * category landing page still resolves, it still appears as a card on its
     * parent's landing page, and its children stay reachable by URL.
     * `undefined` and `false` both mean the node is shown.
     */
    hidden?: boolean;

    /**
     * Required group memberships for visibility (OR-of-membership).
     *
     * The user must be a member of at least one listed group for the node to
     * be visible. Group ids reference rows in the `module_user_groups`
     * collection managed by the user module. `undefined` or `[]` means no
     * group requirement. The set of available groups is admin-defined and
     * fetched via `GET /api/admin/users/groups`.
     */
    requiresGroups?: string[];

    /**
     * Restrict the node to admin users.
     *
     * When true, the node is only visible to members of the `admin` group.
     * Separate from `requiresGroups` so admin gating reads clearly at the
     * call site and stays decoupled from arbitrary group ids.
     */
    requiresAdmin?: boolean;

    /**
     * Timestamp when the node was created.
     */
    createdAt?: Date;

    /**
     * Timestamp when the node was last modified.
     */
    updatedAt?: Date;
}

/**
 * Menu node with children array for tree representation.
 *
 * Extends IMenuNode with a children array, allowing recursive rendering
 * of the entire menu hierarchy.
 */
export interface IMenuNodeWithChildren extends IMenuNode {
    /**
     * Child nodes nested under this node.
     * Empty array if this is a leaf node.
     */
    children: IMenuNodeWithChildren[];
}

/**
 * Resolved viewer context for per-user menu gating.
 *
 * Built by the menu read endpoints from the Better Auth session
 * (`req.authSession`). `groups` drives `requiresGroups`; `isAdmin` is the
 * resolved admin decision driving `requiresAdmin`. Passing `undefined` in
 * place of this object denotes an anonymous visitor, who sees only ungated
 * nodes.
 */
export interface IMenuViewer {
    /** Group ids the viewer belongs to (from the Better Auth session). */
    groups: string[];
    /** Whether the viewer is an administrator (resolved by the caller). */
    isAdmin: boolean;
}
