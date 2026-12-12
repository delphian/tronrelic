'use client';

/**
 * Draws one icon, as a short reference to a shared definition when one is on
 * the page and in full when it is not.
 *
 * Use it in place of rendering a Lucide icon directly wherever the same icon
 * appears many times, such as in the rows of a list, and wrap that content in
 * an `IconSpriteScope` listing the icons. Plugins receive both as
 * `context.ui.SpriteIcon` and `context.ui.IconSpriteScope`.
 *
 * - A referenced icon takes its stroke from the shared definition, so this
 *   component accepts no stroke width, stroke colour, or fill. Render the
 *   Lucide icon directly for an icon that needs one of those.
 * - Colour still works the usual way, through `className` or `style`,
 *   because the definition draws in the current text colour.
 * - A stylesheet rule that reaches inside the icon, such as `.icon path`,
 *   does not match a referenced icon. Style the `<svg>` element itself.
 */
import { useContext } from 'react';
import type { ISpriteIconProps } from '@/types';
import { IconSpriteContext } from './IconSpriteContext';

/** Icon size in pixels when the caller passes none: the Lucide default. */
const DEFAULT_SIZE = 24;

/**
 * The coordinate box every Lucide icon is drawn in. A referenced icon needs
 * it on its own `<svg>`, because the definition is 24 units wide and this is
 * what scales it to the size asked for, including a size set from a
 * stylesheet.
 */
const ICON_VIEW_BOX = '0 0 24 24';

/**
 * Draws `icon` at `size`.
 *
 * Inside an `IconSpriteScope` that lists the icon, the output is an `<svg>`
 * holding one `<use>` that points at the scope's definition. Outside one, or
 * for an icon the scope does not list, the icon component is rendered as it
 * would be anywhere else, so the two outputs look the same.
 *
 * @param props - The published icon props.
 * @param props.icon - The icon component to draw, such as `Send`.
 * @param props.size - Width and height in pixels.
 * @param props.className - Class for the `<svg>` element.
 * @param props.style - Inline style for the `<svg>` element.
 * @param props.aria-label - Names the icon for screen readers. Without it the
 *     icon is decorative and hidden from them.
 * @returns The icon, as a reference or in full.
 */
export function SpriteIcon({ icon: Icon, size = DEFAULT_SIZE, className, style, 'aria-label': ariaLabel }: ISpriteIconProps) {
    const ids = useContext(IconSpriteContext);
    const definitionId = ids?.get(Icon);
    const accessibility = ariaLabel ? { role: 'img', 'aria-label': ariaLabel } : { 'aria-hidden': true as const };

    return definitionId ? (
        <svg width={size} height={size} viewBox={ICON_VIEW_BOX} className={className} style={style} {...accessibility}>
            <use href={`#${definitionId}`} />
        </svg>
    ) : (
        <Icon size={size} className={className} style={style} {...accessibility} />
    );
}
