/**
 * Published props contract for `IconSpriteScope`, exposed to plugins on
 * `context.ui.IconSpriteScope`.
 *
 * The shape is part of the platform's public surface, so it is declared once
 * here and the component imports it.
 */
import type { ComponentType, ReactNode } from 'react';
import type { ISpriteIconGlyphProps } from './ISpriteIconGlyphProps.js';

/**
 * The `IconSpriteScope` surface published to plugins.
 */
export interface IIconSpriteScopeProps {
    /**
     * The icons the content below draws many times, such as the icons in a
     * list's rows. Each is written into the page once, and every `SpriteIcon`
     * inside the scope that asks for one of them refers to that copy.
     *
     * Pass a constant declared outside the component, because the scope
     * recalculates its definitions whenever this array changes identity.
     */
    icons: ReadonlyArray<ComponentType<ISpriteIconGlyphProps>>;

    /** The content that draws the icons. */
    children?: ReactNode;
}
