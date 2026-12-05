/// <reference types="vitest" />

/**
 * Tests for grouping a category landing page's children into sections.
 *
 * The children come from several modules and plugins, so the grouping is the
 * only place the page's section order and headings are decided. These tests
 * pin the order rule, the fallback group, and the uniqueness of the heading
 * ids the jump links target.
 */

import { describe, it, expect } from 'vitest';
import { groupLandingSections } from '../groupLandingSections';

/**
 * Build a minimal child for the grouping, which only reads `section`.
 *
 * @param label - Name used to identify the child in assertions.
 * @param section - The section the child names, or undefined for none.
 * @returns A child shaped like the ones the landing page receives.
 */
function child(label: string, section?: string): { label: string; section?: string } {
    return { label, section };
}

/**
 * Read the labels of a section's children, so assertions stay short.
 *
 * @param items - A section's children.
 * @returns Their labels in order.
 */
function labels(items: { label: string }[]): string[] {
    return items.map(item => item.label);
}

describe('groupLandingSections', () => {
    it('keeps a single group with no heading when no child names a section', () => {
        const sections = groupLandingSections([child('A'), child('B', '  ')]);
        expect(sections).toHaveLength(1);
        expect(sections[0].heading).toBeUndefined();
        expect(labels(sections[0].items)).toEqual(['A', 'B']);
    });

    it('orders sections by their first member and keeps menu order inside each', () => {
        const sections = groupLandingSections([
            child('Energy', 'Energy and staking'),
            child('Counterparty', 'Safety checks'),
            child('Stake', 'Energy and staking'),
            child('Approval', 'Safety checks')
        ]);
        expect(sections.map(section => section.heading)).toEqual(['Energy and staking', 'Safety checks']);
        expect(labels(sections[0].items)).toEqual(['Energy', 'Stake']);
        expect(labels(sections[1].items)).toEqual(['Counterparty', 'Approval']);
    });

    it('matches section text after trimming', () => {
        const sections = groupLandingSections([child('A', 'Safety checks'), child('B', ' Safety checks ')]);
        expect(sections).toHaveLength(1);
        expect(labels(sections[0].items)).toEqual(['A', 'B']);
    });

    it('puts children with no section in a last group with no heading', () => {
        const sections = groupLandingSections([child('Loose'), child('A', 'Safety checks')]);
        expect(sections.map(section => section.heading)).toEqual(['Safety checks', undefined]);
        expect(sections[1].id).toBe('section-other');
        expect(labels(sections[1].items)).toEqual(['Loose']);
    });

    it('builds readable heading ids and keeps them unique', () => {
        const sections = groupLandingSections([
            child('A', 'Wallet utilities'),
            child('B', 'Wallet-utilities'),
            child('C', 'Other'),
            child('D')
        ]);
        expect(sections.map(section => section.id)).toEqual([
            'section-wallet-utilities',
            'section-wallet-utilities-2',
            'section-other',
            'section-other-2'
        ]);
    });

    it('falls back to a numbered id for a heading with no ASCII letters or digits', () => {
        const sections = groupLandingSections([child('A', 'Energy'), child('B', '趣味')]);
        expect(sections[1].id).toBe('section-2');
    });

    it('returns no sections for no children', () => {
        expect(groupLandingSections([])).toEqual([]);
    });
});
