'use client';

/**
 * The React context an `IconSpriteScope` uses to tell the `SpriteIcon`
 * components inside it which icons it has defined.
 *
 * The value maps an icon component to the id of the one copy of its drawing
 * the scope wrote into the page. It is `null` outside any scope, which is how
 * a `SpriteIcon` knows to draw its icon in full instead of referring to a
 * definition that is not on the page.
 */
import { createContext } from 'react';
import type { ComponentType } from 'react';
import type { ISpriteIconGlyphProps } from '@/types';

/** Icon component to definition id, for the nearest enclosing `IconSpriteScope`. */
export const IconSpriteContext = createContext<ReadonlyMap<ComponentType<ISpriteIconGlyphProps>, string> | null>(null);
