/**
 * @fileoverview Keeps the shared warning classification in step with the
 * tags this module's ingestion sources actually assert.
 *
 * The `TronAddress` chip marks a sanctioned or frozen address with a warning
 * icon, and the counterparty check counts a counterparty as flagged. Both
 * decide which tags qualify from the explicit list `ADDRESS_TAG_SEVERITIES` in
 * `@/types`, because there is no severity field on a stored tag to read
 * instead. That leaves the sources and the list as two copies of the same
 * knowledge, and the dangerous direction of drift is silent: a source that
 * starts asserting a new tag, with nobody adding it to the list, renders a
 * flagged address exactly like a safe one. This test is what turns that into
 * a failing build.
 *
 * When a new risk source is added, import its exported tag constant here
 * and add it to `SOURCE_TAGS`. The test then fails until the list classifies
 * it, which is the intended prompt rather than an obstacle. A source whose tags
 * only name an address lists its prefixes in `LABEL_TAG_PREFIXES` instead, and
 * the test then requires that they carry no warning.
 */

import { describe, it, expect } from 'vitest';
import { ADDRESS_TAG_SEVERITIES, getAddressTagSeverity } from '@/types';
import { OFAC_TAG } from '../sources/ofac-sdn.source.js';
import { USDT_TAG } from '../sources/usdt-blacklist.source.js';
import { CHAINALYSIS_TAG } from '../sources/chainalysis.source.js';
import { LABEL_TAG_PREFIXES, RESERVED_TAG_PREFIXES } from '../services/requireTagText.js';

/**
 * Every risk tag a machine ingestion source can write. No human can create one,
 * because `RESERVED_TAG_PREFIXES` rejects the prefixes on every human write
 * path. The label prefixes are reserved too but are not risks, so they are
 * checked separately.
 *
 * This list is written out by hand because no production structure enumerates
 * both the sources and the tag each one asserts: sources are constructed inside
 * `AddressTagsModule.init()`, and `ITagSource` carries no asserted-tag field.
 * The prefix check below is what keeps the hand-written list honest.
 */
const SOURCE_TAGS = [OFAC_TAG, USDT_TAG, CHAINALYSIS_TAG];

describe('address tag severity coverage', () => {
    it('classifies every tag an ingestion source asserts', () => {
        const unclassified = SOURCE_TAGS.filter((tag) => getAddressTagSeverity(tag) === undefined);

        expect(unclassified).toEqual([]);
    });

    it('covers every prefix reserved for a risk source', () => {
        // `RESERVED_TAG_PREFIXES` is production's own list of the prefixes only
        // a machine source may write, and a source added later has to appear
        // there or an operator could forge its assertions. Checking the list
        // above against it is what turns "a fourth source shipped and nobody
        // edited this file" into a failure here, instead of a flagged address
        // that renders exactly like a safe one.
        const uncovered = RESERVED_TAG_PREFIXES.filter(
            (prefix) => !LABEL_TAG_PREFIXES.includes(prefix)
                && !SOURCE_TAGS.some((tag) => tag.toLowerCase().startsWith(prefix))
        );

        expect(uncovered).toEqual([]);
    });

    it('gives no warning to a tag that only names an address', () => {
        const warned = ADDRESS_TAG_SEVERITIES.filter(
            (entry) => LABEL_TAG_PREFIXES.some((prefix) => entry.tag.startsWith(prefix))
        );

        expect(warned).toEqual([]);
    });

    it('lists no tag outside the reserved prefixes', () => {
        // The other direction: a tag here that no prefix reserves is either a
        // typo or a tag a human can write, and neither belongs in a list whose
        // whole premise is "only a source produces these".
        const unreserved = SOURCE_TAGS.filter(
            (tag) => !RESERVED_TAG_PREFIXES.some((prefix) => tag.toLowerCase().startsWith(prefix))
        );

        expect(unreserved).toEqual([]);
    });

    it('classifies each source tag as a warning', () => {
        const severities = SOURCE_TAGS.map((tag) => getAddressTagSeverity(tag)?.severity);

        expect(severities).toEqual(SOURCE_TAGS.map(() => 'warning'));
    });

    it('carries no entry that no source asserts', () => {
        // A stale entry is the milder failure — it warns on a tag nothing writes
        // — but it also means the list has stopped describing reality, which is
        // how the useful direction of this test rots.
        const orphaned = ADDRESS_TAG_SEVERITIES
            .map((entry) => entry.tag)
            .filter((tag) => !SOURCE_TAGS.includes(tag));

        expect(orphaned).toEqual([]);
    });

    it('gives every entry a label that is not just the tag text', () => {
        // The label is what the chip's tooltip and its screen-reader
        // announcement say. Echoing `usdt:frozen` back at the reader would leave
        // the icon as unexplained as it was without one.
        ADDRESS_TAG_SEVERITIES.forEach((entry) => {
            expect(entry.label.trim().length).toBeGreaterThan(entry.tag.length);
            expect(entry.label).not.toBe(entry.tag);
        });
    });
});
