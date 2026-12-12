/// <reference types="vitest" />

/**
 * Id assignment tests for the icon sprite.
 *
 * An icon drawn by reference is blank when the id it points at is not on the
 * page, and wrong when two definitions share an id. These pin the rules that
 * keep both from happening: every listed icon gets exactly one id, an
 * enclosing scope's definition is reused instead of repeated, and ids from
 * different scopes never collide.
 */

import { describe, it, expect } from 'vitest';
import type { ComponentType } from 'react';
import type { ISpriteIconGlyphProps } from '@/types';
import { assignSpriteIconIds } from '../assignSpriteIconIds';

/**
 * Builds a stand-in icon component. The function under test compares icons
 * by identity and never renders them, so an empty component is enough.
 */
const makeIcon = (): ComponentType<ISpriteIconGlyphProps> => () => null;

describe('assignSpriteIconIds', () => {
    it('defines each listed icon once, in order, with ids built from the scope id', () => {
        const send = makeIcon();
        const store = makeIcon();

        const { ids, own } = assignSpriteIconIds([send, store], null, 'scope');

        expect(own).toEqual([
            { icon: send, id: 'scope-0' },
            { icon: store, id: 'scope-1' }
        ]);
        expect(ids.get(send)).toBe('scope-0');
        expect(ids.get(store)).toBe('scope-1');
    });

    it('defines an icon listed twice only once', () => {
        const send = makeIcon();

        const { ids, own } = assignSpriteIconIds([send, send], null, 'scope');

        expect(own).toHaveLength(1);
        expect(ids.size).toBe(1);
    });

    it('reuses the definition of an enclosing scope instead of writing a second one', () => {
        const send = makeIcon();
        const store = makeIcon();
        const outer = assignSpriteIconIds([send], null, 'outer');

        const inner = assignSpriteIconIds([send, store], outer.ids, 'inner');

        expect(inner.own).toEqual([{ icon: store, id: 'inner-0' }]);
        expect(inner.ids.get(send)).toBe('outer-0');
        expect(inner.ids.get(store)).toBe('inner-0');
    });

    it('leaves the enclosing scope\'s ids unchanged', () => {
        const send = makeIcon();
        const store = makeIcon();
        const outer = assignSpriteIconIds([send], null, 'outer');

        assignSpriteIconIds([store], outer.ids, 'inner');

        expect(outer.ids.size).toBe(1);
        expect(outer.ids.has(store)).toBe(false);
    });

    it('gives two scopes listing the same icon different ids', () => {
        const send = makeIcon();

        const first = assignSpriteIconIds([send], null, 'a');
        const second = assignSpriteIconIds([send], null, 'b');

        expect(first.ids.get(send)).not.toBe(second.ids.get(send));
    });

    it('returns nothing to define for an empty list', () => {
        const { ids, own } = assignSpriteIconIds([], null, 'scope');

        expect(own).toEqual([]);
        expect(ids.size).toBe(0);
    });
});
