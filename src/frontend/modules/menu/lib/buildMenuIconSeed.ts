/**
 * @fileoverview Renders the menu icons a page needs on the server, for `MenuIconSeedProvider`.
 *
 * Server-only. This file reaches the whole `lucide-react` namespace through
 * `resolveIcon`, which is over 500 KB of code. That costs nothing in a server
 * component, but importing this file from a `'use client'` module would put
 * the whole library into the browser bundle, which is the cost it exists to
 * remove. It is exported only from `modules/menu/server`.
 *
 * Each icon is rendered without a size. `MenuNodeIcon` places it in a wrapper
 * already sized to the caller's `size`, and its stylesheet stretches the SVG
 * to fill that wrapper, so one rendered element serves every size a page
 * draws the same icon at.
 *
 * The element is built with `createElement` in a `.ts` file rather than as
 * JSX. `modules/menu/server` is also imported by plain server code such as the
 * page breadcrumb resolver, whose node tests load this file, and the project
 * leaves JSX untransformed (`"jsx": "preserve"`), so JSX here fails to parse.
 *
 * @module modules/menu/lib/buildMenuIconSeed
 */

import { createElement, type ReactNode } from 'react';
import { resolveIcon } from '../components/CategoryLandingPage/iconResolver';
import type { MenuIconSeed } from '../types';

/**
 * Render each named icon once, recording names that do not resolve.
 *
 * @param names - Lucide export names the page's menus and widgets draw
 *   through `MenuNodeIcon`, such as `'Wrench'`. Repeats are harmless.
 * @returns The rendered icons keyed by name, with `null` for a name that is
 *   not a Lucide icon, so the browser hides that slot instead of loading the
 *   library to check the name again.
 */
export function buildMenuIconSeed(names: Iterable<string>): MenuIconSeed {
    const seed: Record<string, ReactNode | null> = {};

    for (const name of names) {
        if (!Object.prototype.hasOwnProperty.call(seed, name)) {
            const Icon = resolveIcon(name);
            seed[name] = Icon ? createElement(Icon) : null;
        }
    }

    return seed;
}
