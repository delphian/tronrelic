/**
 * Menu module public API exports.
 *
 * Frontend module for menu navigation with Priority+ overflow handling.
 * Provides components, hooks, and types for rendering adaptive navigation
 * that automatically moves overflow items to a "More" dropdown.
 *
 * @example
 * ```tsx
 * import { PriorityNav, useMenuConfig } from '../modules/menu';
 *
 * function Navigation() {
 *     const config = useMenuConfig('main');
 *     const items = menuNodes.map(node => ({
 *         id: node._id,
 *         node: <Link href={node.url}>{node.label}</Link>
 *     }));
 *
 *     return (
 *         <PriorityNav
 *             items={items}
 *             enabled={config.overflow?.enabled}
 *             collapseAtCount={config.overflow?.collapseAtCount}
 *         />
 *     );
 * }
 * ```
 */

// Components
export { PriorityNav } from './components';
export type { IPriorityNavProps, IPriorityNavItem } from './components';
// CategoryLandingPage is exported from `./server`, not here: it imports the
// whole lucide-react library, and this barrel is loaded by the site menu on
// every page.
export { MenuSeedProvider, useMenuSeed } from './components';
export { TabBar } from './components';
export type { ITabBarProps } from './components';
export { SearchTitleField } from './components';
export type { ISearchTitleFieldProps } from './components';

// Hooks
export { useMenuConfig, useBodyScrollLock, useMenuTree } from './hooks';

// Redux slice
export { default as menuReducer, menuTreeSeeded, refetchMenuTree } from './slice';
export type { MenuState } from './slice';

// Types
export type { IMenuNamespaceConfig, IUseMenuConfigResult, IMenuSeed } from './types';
