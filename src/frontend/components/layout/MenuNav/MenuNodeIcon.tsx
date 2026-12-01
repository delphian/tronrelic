/**
 * Lazy-loaded menu icon that holds its space before the glyph arrives.
 *
 * `MenuNavClient` renders on every page, so importing the full
 * `lucide-react` namespace from a `'use client'` module would inflate the
 * main bundle by ~1 MB. `next/dynamic({ ssr: false })` defers the import
 * to a separate chunk that loads after hydration, so the server and the
 * first client render have no glyph to draw.
 *
 * The glyph still has to occupy its final width from the first paint.
 * `PriorityNav` decides which tabs fit by measuring their widths, and a
 * glyph that arrived later would widen every tab and push the last ones
 * into "More" while the visitor watches. The wrapper is therefore sized
 * to the icon in the server HTML and the glyph fills it when its chunk
 * loads. A name that does not resolve to an icon gives the space back.
 */
'use client';

import dynamic from 'next/dynamic';
import styles from './MenuNodeIcon.module.scss';

const MenuNodeIconLoader = dynamic(() => import('./MenuNodeIconLoader'), { ssr: false });

/**
 * Props for `MenuNodeIcon`.
 */
interface IMenuNodeIconProps {
    /**
     * Lucide export name stored on the menu node, such as `'Zap'`.
     */
    name: string;

    /**
     * Edge length of the icon in pixels. The wrapper reserves this much
     * space in both directions before the glyph loads.
     * @default 16
     */
    size?: number;

    /**
     * Class from the caller's stylesheet, applied to the wrapper so a rule
     * that hides or colours the icon covers the reserved space as well as
     * the glyph.
     */
    className?: string;
}

/**
 * Render a menu node's icon inside a wrapper sized to the icon, so the
 * surrounding tab or link has its final width before the icon chunk loads.
 *
 * @param props - The icon name, its size, and an optional caller class
 * @returns The sized wrapper holding the lazily loaded glyph
 */
export function MenuNodeIcon({ name, size = 16, className }: IMenuNodeIconProps) {
    const slotClassName = className ? `${styles.slot} ${className}` : styles.slot;

    return (
        <span className={slotClassName} style={{ width: size, height: size }} aria-hidden="true">
            <MenuNodeIconLoader name={name} size={size} />
        </span>
    );
}
