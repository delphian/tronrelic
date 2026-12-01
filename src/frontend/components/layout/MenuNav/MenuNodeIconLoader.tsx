/**
 * Inner icon renderer for `<MenuNodeIcon>`.
 *
 * Imported only through `next/dynamic` in `MenuNodeIcon.tsx`, so the
 * `lucide-react` namespace import sits in a separate chunk that loads on
 * the first menu render rather than ballooning the initial bundle. The
 * resolver itself is shared with `CategoryLandingPage` for identical
 * name-resolution behavior across surfaces.
 */
'use client';

import { resolveIcon } from '../../../modules/menu/components/CategoryLandingPage/iconResolver';

/**
 * Props for `MenuNodeIconLoader`.
 */
interface IMenuNodeIconLoaderProps {
    /**
     * Lucide export name stored on the menu node.
     */
    name: string;

    /**
     * Edge length of the glyph in pixels, matching the wrapper's reserved
     * space.
     * @default 16
     */
    size?: number;
}

/**
 * Render the lucide icon for `name` inside the wrapper `MenuNodeIcon`
 * reserved for it.
 *
 * A name that does not resolve renders an empty marker instead of nothing.
 * The wrapper cannot tell an icon that is still loading from one that never
 * will, since both leave it empty, so the marker is what lets its stylesheet
 * collapse the reserved space for a misconfigured name. The wrapper is
 * `aria-hidden`, because the link or button around it already carries the
 * accessible name.
 *
 * @param props - The icon name and its size
 * @returns The glyph, or the unresolved marker
 */
export default function MenuNodeIconLoader({ name, size = 16 }: IMenuNodeIconLoaderProps) {
    const Icon = resolveIcon(name);

    return Icon
        ? <Icon size={size} />
        : <span data-menu-node-icon-unresolved="" />;
}
