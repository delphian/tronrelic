/**
 * @fileoverview Lists the icon names stored on the nodes of server-fetched menu trees.
 *
 * The root layout renders each menu icon on the server so the browser never
 * has to load the whole `lucide-react` library to draw a menu. To do that it
 * needs the set of names the page's menus use, including nodes nested inside
 * dropdowns, which only appear after a click but must not trigger a library
 * download when they do.
 *
 * @module modules/menu/lib/collectMenuIconNames
 */

import type { MenuNodeSerialized } from '@/shared';
import type { IMenuSeed } from '../types';

/**
 * Collect every distinct icon name in a set of menu trees, at any depth.
 *
 * @param seeds - The trees the root layout fetched for this visitor, keyed
 *   by namespace. Every node in every tree is visited, because a nested node
 *   is drawn as soon as its parent's dropdown opens.
 * @returns Each icon name once, in the order first seen. Nodes with no icon,
 *   or an empty one, add nothing.
 */
export function collectMenuIconNames(seeds: Readonly<Record<string, IMenuSeed>>): string[] {
    const names = new Set<string>();
    const pending: MenuNodeSerialized[] = Object.values(seeds).flatMap(seed => seed.roots);

    while (pending.length > 0) {
        const node = pending.shift()!;
        if (typeof node.icon === 'string' && node.icon !== '') {
            names.add(node.icon);
        }
        pending.push(...(node.children ?? []));
    }

    return Array.from(names);
}
