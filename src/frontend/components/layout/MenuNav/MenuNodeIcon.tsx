/**
 * Menu icon that draws the server-rendered glyph when the page has one,
 * and loads it lazily otherwise.
 *
 * A menu node stores its icon as a Lucide export name, and turning a name
 * into a component in the browser needs the whole `lucide-react` namespace,
 * over 500 KB of code. The root layout therefore renders every icon the
 * page's menus name on the server and passes the finished elements down
 * through `MenuIconSeedProvider`. A name found there is drawn straight away,
 * in the server HTML, and costs the browser no library code at all.
 *
 * A name the seed does not hold falls back to `MenuNodeIconLoader`, behind
 * `next/dynamic({ ssr: false })`, which loads the library in its own chunk
 * after hydration. That covers an icon added by a live menu update and an
 * admin page's own tab row, whose menu the layout does not fetch.
 *
 * Either way the glyph occupies its final width from the first paint.
 * `PriorityNav` decides which tabs fit by measuring their widths, and a
 * glyph that arrived later would widen every tab and push the last ones
 * into "More" while the visitor watches. The wrapper is therefore sized
 * to the icon in the server HTML and the glyph fills it. A name that does
 * not resolve to an icon gives the space back.
 */
'use client';

import dynamic from 'next/dynamic';
import { useMenuIconSeed } from '../../../modules/menu/components/MenuIconSeedProvider';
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
     * space in both directions, and the glyph fills it.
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
 * surrounding tab or link has its final width from the first paint.
 *
 * @param props - The icon name, its size, and an optional caller class
 * @returns The sized wrapper holding the server-rendered glyph, the
 *   unresolved marker, or the lazily loaded glyph
 */
export function MenuNodeIcon({ name, size = 16, className }: IMenuNodeIconProps) {
    const slotClassName = className ? `${styles.slot} ${className}` : styles.slot;
    const lookup = useMenuIconSeed(name);

    let glyph;
    if (!lookup.seeded) {
        glyph = <MenuNodeIconLoader name={name} size={size} />;
    } else if (lookup.icon === null) {
        // The marker the stylesheet collapses the slot on, the same one the
        // loader renders for a name that does not resolve.
        glyph = <span data-menu-node-icon-unresolved="" />;
    } else {
        glyph = lookup.icon;
    }

    return (
        <span className={slotClassName} style={{ width: size, height: size }} aria-hidden="true">
            {glyph}
        </span>
    );
}
