'use client';

/**
 * Writes a set of icons into the page once, so the content inside it can draw
 * each of them many times at the cost of a short reference.
 *
 * It exists because an inline SVG icon repeats its whole drawing every time
 * it appears. A list page that shows the same twenty icons in every row sent
 * about 200 KB of identical markup, which counts toward the 2 MB of HTML a
 * search crawler reads from a page.
 *
 * - Each definition is the icon component's own `<svg>`, given an id, inside
 *   one hidden `<svg>`. They are rendered before the children, so they are
 *   already on the page when the first icon that refers to them arrives.
 *   Nothing flashes in.
 * - Do not wrap a definition in a `<symbol>`. Every reference to a symbol
 *   that holds an `<svg>` builds two nested drawing areas instead of one,
 *   which measurably raises the paint work each time the page scrolls.
 * - The hidden `<svg>` uses `display: none`, so it creates no box and cannot
 *   become an item in its parent's grid or flex layout.
 * - This component must not import a stylesheet. The plugin context imports
 *   it, so the root layout loads it, and any stylesheet it imported would be
 *   written into every page on the site.
 * - A definition is the icon component's own output, so a sprite icon is
 *   drawn from exactly the markup the icon library produces.
 * - Wrap a list's outermost element, never the rows inside a `<table>` or
 *   `<ul>`. The browser moves an `<svg>` it finds inside a table out of it
 *   while reading the HTML, and React then fails to match the page.
 */
import { useContext, useId, useMemo } from 'react';
import type { CSSProperties } from 'react';
import type { IIconSpriteScopeProps } from '@/types';
import { IconSpriteContext } from './IconSpriteContext';
import { assignSpriteIconIds } from './assignSpriteIconIds';

/**
 * Hides the definitions. It is an inline style because an inline style needs
 * no stylesheet, and because no stylesheet rule can override it and make the
 * definitions take up space.
 */
const SPRITE_STYLE: CSSProperties = { display: 'none' };

/**
 * Defines the listed icons once and lets every `SpriteIcon` below refer to
 * them.
 *
 * A scope nested inside another reuses the outer scope's definitions and adds
 * only the icons the outer one lacks. An icon that no scope lists is still
 * drawn, in full, by `SpriteIcon` itself, so leaving an icon out of `icons`
 * costs bytes and never breaks the page.
 *
 * @example
 * ```tsx
 * const ROW_ICONS = [Send, ExternalLink];
 *
 * <IconSpriteScope icons={ROW_ICONS}>
 *     {rows.map((row) => <SpriteIcon key={row.id} icon={Send} size={14} />)}
 * </IconSpriteScope>
 * ```
 *
 * @param props - The published scope props.
 * @param props.icons - The icons the children draw many times. Pass a
 *     constant declared outside the component.
 * @param props.children - The content that draws the icons.
 * @returns The hidden definitions followed by the children.
 */
export function IconSpriteScope({ icons, children }: IIconSpriteScopeProps) {
    const scopeId = useId();
    const inherited = useContext(IconSpriteContext);
    /**
     * Assigns the ids once per icon list. Assigning them on every render would
     * give the context a new map each time, and every icon below would render
     * again.
     */
    const { ids, own } = useMemo(() => assignSpriteIconIds(icons, inherited, scopeId), [icons, inherited, scopeId]);

    return (
        <IconSpriteContext.Provider value={ids}>
            {own.length > 0 && (
                <svg style={SPRITE_STYLE} aria-hidden="true">
                    {own.map(({ icon: Icon, id }) => (
                        <Icon key={id} id={id} />
                    ))}
                </svg>
            )}
            {children}
        </IconSpriteContext.Provider>
    );
}
