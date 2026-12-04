/**
 * @fileoverview The menu icons the root layout renders on the server and sends with the page.
 *
 * Menu nodes store an icon as a Lucide export name, such as `'Wrench'`. Turning
 * that name into a component needs the whole `lucide-react` namespace, which
 * is over 500 KB of code. The server can import it at no cost to the visitor,
 * so the root layout renders each icon the page's menus name and hands the
 * finished elements to the browser in this map. `MenuNodeIcon` draws from it
 * and loads the icon library only for a name the map does not hold.
 */

import type { ReactNode } from 'react';

/**
 * Pre-rendered icons keyed by the Lucide export name stored on a menu node.
 *
 * A key mapped to `null` is a name the server could not resolve to an icon.
 * It is recorded rather than left out so the browser can collapse the icon's
 * space straight away instead of loading the whole library to find out.
 */
export type MenuIconSeed = Readonly<Record<string, ReactNode | null>>;
