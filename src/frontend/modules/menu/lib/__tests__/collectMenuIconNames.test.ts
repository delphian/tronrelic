/// <reference types="vitest" />

/**
 * Tests for the icon names the root layout collects from menu trees.
 *
 * A nested node's icon only appears once its parent's dropdown opens, so a
 * collector that stopped at the roots would let that click load the whole
 * lucide-react library in the browser.
 */

import { describe, it, expect } from 'vitest';
import type { MenuNodeSerialized } from '@/shared';
import type { IMenuSeed } from '../../types';
import { collectMenuIconNames } from '../collectMenuIconNames';

/** Build a serialized node with only the fields the collector reads. */
function node(icon: string | undefined, children?: MenuNodeSerialized[]): MenuNodeSerialized {
    return { icon, children } as MenuNodeSerialized;
}

/** Wrap roots in the seed shape the layout passes. */
function seed(roots: MenuNodeSerialized[]): IMenuSeed {
    return { roots, generatedAt: '2026-01-01T00:00:00.000Z' } as IMenuSeed;
}

describe('collectMenuIconNames', () => {
    it('collects icons at every depth across every namespace, once each', () => {
        const seeds = {
            main: seed([node('Home'), node('Wrench', [node('Zap', [node('Coins')])])]),
            mobile: seed([node('Home'), node('Menu')])
        };
        expect(collectMenuIconNames(seeds)).toEqual(['Home', 'Wrench', 'Menu', 'Zap', 'Coins']);
    });

    it('skips nodes with no icon or an empty one', () => {
        expect(collectMenuIconNames({ main: seed([node(undefined), node(''), node('Star')]) })).toEqual(['Star']);
    });

    it('returns nothing for no seeds', () => {
        expect(collectMenuIconNames({})).toEqual([]);
    });
});
