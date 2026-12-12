/**
 * The props an icon component must accept to be drawn through `SpriteIcon` or
 * defined in an `IconSpriteScope`.
 *
 * The types package cannot import `lucide-react`, so the two published icon
 * contracts describe an icon by the props it takes instead of by Lucide's own
 * type. Every Lucide icon accepts all of these.
 */
import type { CSSProperties } from 'react';

/**
 * What `SpriteIcon` passes to an icon component when it draws the icon in
 * full, which it does for any icon no enclosing `IconSpriteScope` defines.
 */
export interface ISpriteIconGlyphProps {
    /**
     * Set on the one copy an `IconSpriteScope` writes into the page, so each
     * `SpriteIcon` can refer to that copy by id. The icon component must put
     * it on its `<svg>` element.
     */
    id?: string;

    /**
     * Width and height, in pixels when it is a number. `SpriteIcon` always
     * passes a number. The string form is listed because Lucide's icons accept
     * one, and TypeScript accepts a Lucide icon here only when the two `size`
     * types are the same.
     */
    size?: number | string;

    /** Class for the `<svg>` element. */
    className?: string;

    /** Inline style for the `<svg>` element, such as a token colour. */
    style?: CSSProperties;

    /** Set on a decorative icon so screen readers skip it. */
    'aria-hidden'?: boolean | 'true' | 'false';

    /** The icon's name for screen readers when it carries meaning on its own. */
    'aria-label'?: string;

    /** Set to `img` alongside `aria-label`. */
    role?: string;
}
