/**
 * Works out which icons an `IconSpriteScope` must write into the page and the
 * id each `SpriteIcon` inside it refers to.
 *
 * It is a plain function, apart from the component, so the rules can be
 * tested without rendering anything:
 *
 * - An icon listed twice is defined once.
 * - An icon an enclosing scope already defines is not defined again. The
 *   inner scope passes the outer id through instead.
 * - Ids are built from the scope's own React id, so two scopes on one page
 *   never produce the same id, and the server and the browser agree on them.
 */
import type { ComponentType } from 'react';
import type { ISpriteIconGlyphProps } from '@/types';

/** One icon a scope defines, with the id its single copy in the page carries. */
export interface ISpriteIconDefinition {
    /** The icon component the scope renders once as the definition. */
    icon: ComponentType<ISpriteIconGlyphProps>;

    /** The definition's id, unique in the document. */
    id: string;
}

/** What a scope renders and what it hands to the icons inside it. */
export interface ISpriteIconAssignment {
    /**
     * Every icon a `SpriteIcon` inside the scope may refer to, with the id of
     * its definition. Holds the enclosing scope's icons as well as this
     * scope's.
     */
    ids: ReadonlyMap<ComponentType<ISpriteIconGlyphProps>, string>;

    /** The icons this scope writes into the page itself, in order. */
    own: ReadonlyArray<ISpriteIconDefinition>;
}

/**
 * Assigns an id to each icon a scope lists, so the scope knows what to define
 * and the icons inside it know what to refer to.
 *
 * @param icons - The icons the scope's content draws many times.
 * @param inherited - The ids an enclosing scope already defines, or `null`
 *     when there is none. These are reused, so one icon is never written
 *     into the page twice by nested scopes.
 * @param scopeId - The scope's own unique id, used as the prefix of every id
 *     it creates. Pass the value of React's `useId()`.
 * @returns The ids available inside the scope and the definitions the scope
 *     must render.
 */
export function assignSpriteIconIds(
    icons: ReadonlyArray<ComponentType<ISpriteIconGlyphProps>>,
    inherited: ReadonlyMap<ComponentType<ISpriteIconGlyphProps>, string> | null,
    scopeId: string
): ISpriteIconAssignment {
    const ids = new Map<ComponentType<ISpriteIconGlyphProps>, string>(inherited ?? []);
    const own: ISpriteIconDefinition[] = [];

    for (const icon of icons) {
        if (!ids.has(icon)) {
            const id = `${scopeId}-${own.length}`;
            ids.set(icon, id);
            own.push({ icon, id });
        }
    }

    return { ids, own };
}
