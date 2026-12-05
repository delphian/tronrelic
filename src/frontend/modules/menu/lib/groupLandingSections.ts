/**
 * @fileoverview Groups a category landing page's children into headed sections.
 *
 * A landing page with many children, such as `/tools`, is hard to scan as one
 * flat grid of cards. Each child can name the section it belongs to through
 * `IMenuNode.section`, and this function gathers siblings that name the same
 * section so the page can draw them under one heading. The cards come from
 * several modules and plugins, so the grouping has to be worked out from the
 * children themselves rather than from a list kept in one place.
 *
 * Rules:
 * - Section text is matched exactly after trimming.
 * - Sections appear in the order of their first member. The children arrive
 *   sorted by `order`, so that is the order of each section's lowest member.
 * - Children with no section go into one last group with no heading.
 * - When no child names a section, the result is a single group with no
 *   heading, and the page keeps its plain grid.
 *
 * @module modules/menu/lib/groupLandingSections
 */

import type { ILandingSection } from '../types/ILandingSection';

/** Id prefix every section heading carries, so it cannot clash with other ids on the page. */
const SECTION_ID_PREFIX = 'section-';

/** Readable part of the id of the group of children that set no section. */
const UNSECTIONED_SLUG = 'other';

/**
 * Turn a heading into the readable part of its element id.
 *
 * Lowercase ASCII letters and digits are kept and every run of anything
 * else becomes one hyphen, so "Energy and staking" becomes
 * `energy-and-staking`. A heading with no ASCII letters or digits, such as
 * one written in Chinese, gives an empty string, and the caller falls back
 * to a numbered id.
 *
 * @param heading - The trimmed section heading.
 * @returns The slug, possibly empty.
 */
function slugifyHeading(heading: string): string {
    return heading
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
}

/**
 * Reserve an element id that no earlier section on the page has taken.
 *
 * Two headings can slug alike, such as "Wallet utilities" and
 * "Wallet-utilities", and a duplicate id would send a jump link to the
 * wrong heading. A taken id gets `-2`, `-3`, and so on until it is free.
 *
 * @param slug - The readable part of the id, or an empty string when the
 *   heading had none.
 * @param position - The section's one-based place on the page, used when
 *   the slug is empty so the id is still stable for the same set of sections.
 * @param taken - Ids already given out on this page. The returned id is
 *   added to it.
 * @returns A unique id for the section heading.
 */
function reserveSectionId(slug: string, position: number, taken: Set<string>): string {
    const base = `${SECTION_ID_PREFIX}${slug || String(position)}`;
    let candidate = base;
    let suffix = 2;
    while (taken.has(candidate)) {
        candidate = `${base}-${suffix}`;
        suffix += 1;
    }
    taken.add(candidate);

    return candidate;
}

/**
 * Group a landing page's children by the section each one names.
 *
 * @template T - The child type. Only `section` is read, so the page can pass
 *   the children exactly as it received them.
 * @param items - The container's children, already sorted by menu order.
 *   Order inside each section is kept as given.
 * @returns The sections in display order, each with a unique heading id.
 *   When no child names a section, a single group with no heading.
 */
export function groupLandingSections<T extends { section?: string }>(items: readonly T[]): ILandingSection<T>[] {
    const groups = new Map<string, T[]>();
    const unsectioned: T[] = [];

    for (const item of items) {
        const heading = item.section?.trim() ?? '';
        if (heading) {
            const members = groups.get(heading) ?? [];
            members.push(item);
            groups.set(heading, members);
        } else {
            unsectioned.push(item);
        }
    }

    const taken = new Set<string>();
    const sections: ILandingSection<T>[] = [];
    for (const [heading, members] of groups) {
        sections.push({
            id: reserveSectionId(slugifyHeading(heading), sections.length + 1, taken),
            heading,
            items: members
        });
    }
    if (unsectioned.length > 0) {
        sections.push({
            id: reserveSectionId(UNSECTIONED_SLUG, sections.length + 1, taken),
            items: unsectioned
        });
    }

    return sections;
}
