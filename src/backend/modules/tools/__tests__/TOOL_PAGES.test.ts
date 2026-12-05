/// <reference types="vitest" />

/**
 * Tests for the layout rules of the `/tools` landing page that `TOOL_PAGES` sets.
 *
 * The landing page orders its sections by their lowest-ordered card and
 * groups cards by exact section text, so a tool placed outside its section's
 * band of `order` values would drag a section out of place, and two cards
 * with one icon are hard to tell apart. These tests keep the list honest as
 * tools are added.
 */

import { describe, it, expect } from 'vitest';
import { TOOLS_MENU_SECTIONS } from '@/types';
import { TOOL_PAGES } from '../services/TOOL_PAGES.js';

/**
 * The `order` band each section owns, as documented on `TOOLS_MENU_SECTIONS`.
 * Plugins slot their cards into the same bands.
 */
const SECTION_BANDS: Record<string, [number, number]> = {
    [TOOLS_MENU_SECTIONS.energy]: [10, 19],
    [TOOLS_MENU_SECTIONS.safety]: [20, 29],
    [TOOLS_MENU_SECTIONS.wallet]: [30, 39],
    [TOOLS_MENU_SECTIONS.network]: [40, 49],
    [TOOLS_MENU_SECTIONS.fun]: [50, 59]
};

describe('TOOL_PAGES', () => {
    it('places every tool inside its section\'s band of order values', () => {
        for (const page of TOOL_PAGES) {
            const [low, high] = SECTION_BANDS[page.section];
            expect(page.order).toBeGreaterThanOrEqual(low);
            expect(page.order).toBeLessThanOrEqual(high);
        }
    });

    it('lists the tools in menu order', () => {
        const orders = TOOL_PAGES.map(page => page.order);
        expect(orders).toEqual([...orders].sort((a, b) => a - b));
    });

    it('gives every tool its own icon', () => {
        const icons = TOOL_PAGES.map(page => page.icon);
        expect(new Set(icons).size).toBe(icons.length);
    });

    it('gives every tool its own order value, so ties never fall back to label order', () => {
        const orders = TOOL_PAGES.map(page => page.order);
        expect(new Set(orders).size).toBe(orders.length);
    });
});
