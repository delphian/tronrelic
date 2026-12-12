/**
 * Published props contract for `SpriteIcon`, exposed to plugins on
 * `context.ui.SpriteIcon`.
 *
 * The shape is part of the platform's public surface, so it is declared once
 * here and the component imports it. The set of props is deliberately small:
 * an icon drawn from a sprite takes its stroke from the shared definition, so
 * the contract offers no stroke width, stroke colour, or fill to override.
 */
import type { ComponentType, CSSProperties } from 'react';
import type { ISpriteIconGlyphProps } from './ISpriteIconGlyphProps.js';

/**
 * The `SpriteIcon` surface published to plugins.
 */
export interface ISpriteIconProps {
    /**
     * The icon to draw, passed as the component itself, such as `Send` from
     * `lucide-react`. Inside an `IconSpriteScope` that lists the same
     * component, the icon is drawn as a short reference to the scope's shared
     * definition. Anywhere else it is drawn in full, so the result looks the
     * same either way.
     */
    icon: ComponentType<ISpriteIconGlyphProps>;

    /** Width and height in pixels. Defaults to 24, the same as a Lucide icon. */
    size?: number;

    /** Class for the `<svg>` element, for colour and layout. */
    className?: string;

    /** Inline style for the `<svg>` element, such as `color: var(--color-warning)`. */
    style?: CSSProperties;

    /**
     * Names the icon for screen readers when it carries meaning on its own.
     * Leave it out for a decorative icon, which is then hidden from them.
     */
    'aria-label'?: string;
}
