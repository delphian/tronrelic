/**
 * @fileoverview Server-only exports of the menu module.
 *
 * Kept apart from the module's `index.ts` because these run during server
 * rendering and would drag server-only code into client bundles if the
 * client barrel re-exported them.
 *
 * `CategoryLandingPage` is a server component that resolves icon names
 * through `iconResolver`, which imports the whole lucide-react library. It
 * lives here because the site menu imports the client barrel on every page,
 * and webpack evaluates every module a barrel re-exports.
 *
 * @module modules/menu/server
 */

export { CategoryLandingPage } from './components/CategoryLandingPage';
export { fetchMenuNamespace } from './lib/fetchMenuNamespace';
export { fetchMenuCategory } from './lib/fetchMenuCategory';
export { CATEGORY_MENU_NAMESPACE } from './lib/CATEGORY_MENU_NAMESPACE';
export { collectMenuIconNames } from './lib/collectMenuIconNames';
export { buildMenuIconSeed } from './lib/buildMenuIconSeed';
export type { IMenuCategory } from './types/IMenuCategory';
