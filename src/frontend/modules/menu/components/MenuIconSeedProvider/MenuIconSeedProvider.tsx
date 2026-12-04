'use client';

/**
 * @fileoverview Carries the menu icons the server rendered to every `MenuNodeIcon` on the page.
 *
 * A menu node names its icon as a Lucide export, and resolving a name in the
 * browser means loading the whole `lucide-react` library, over 500 KB of code
 * that ran as a long task on every page. The root layout renders each icon the
 * page's menus use on the server instead (`buildMenuIconSeed`), and this
 * provider hands the finished elements down. Because the icons arrive in the
 * server HTML, they are also on screen from the first paint rather than
 * appearing after hydration.
 *
 * The seed covers what the server knew at render time. An icon added later by
 * a `menu:update` refetch, or one on a page whose menus the layout does not
 * fetch, such as an admin page's own tab row, is not in it, and
 * `MenuNodeIcon` falls back to loading the library for that name.
 *
 * @module modules/menu/components/MenuIconSeedProvider
 */

import { createContext, useContext, type ReactNode } from 'react';
import type { MenuIconSeed } from '../../types';

/** Context holding the seed; empty outside a provider, so every icon falls back to the loader. */
const MenuIconSeedContext = createContext<MenuIconSeed>({});

/**
 * What a seed lookup found: either nothing, so the caller loads the icon
 * itself, or the server's answer, which is the rendered icon or null for a
 * name that is not an icon.
 */
type MenuIconSeedLookup = { seeded: false } | { seeded: true; icon: ReactNode | null };

/**
 * Props for {@link MenuIconSeedProvider}.
 */
interface IMenuIconSeedProviderProps {
    /** Icons the root layout rendered on the server, keyed by Lucide export name. */
    icons: MenuIconSeed;
    /** The subtree whose menu icons may draw from the seed. */
    children: ReactNode;
}

/**
 * Provide the server-rendered menu icons to the components below.
 *
 * @param props - The rendered icons and the subtree that reads them.
 * @returns The children, wrapped in the icon seed context.
 */
export function MenuIconSeedProvider({ icons, children }: IMenuIconSeedProviderProps) {
    return <MenuIconSeedContext.Provider value={icons}>{children}</MenuIconSeedContext.Provider>;
}

/**
 * Look up one icon in the server-rendered seed.
 *
 * @param name - The Lucide export name stored on the menu node.
 * @returns `{ seeded: false }` when the server did not render this name, so
 *   the caller loads it itself. Otherwise `{ seeded: true, icon }`, where
 *   `icon` is the rendered element, or null for a name the server found is
 *   not an icon, so the caller can hide the slot without loading anything.
 */
export function useMenuIconSeed(name: string): MenuIconSeedLookup {
    const icons = useContext(MenuIconSeedContext);
    const result: MenuIconSeedLookup = Object.prototype.hasOwnProperty.call(icons, name)
        ? { seeded: true, icon: icons[name] ?? null }
        : { seeded: false };
    return result;
}
