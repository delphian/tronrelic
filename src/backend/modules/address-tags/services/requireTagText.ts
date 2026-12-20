/**
 * @fileoverview The one rule for what counts as valid tag text.
 *
 * Every path that stores or reads a tag checks its text here: the tag service
 * for assignments and definitions, and the judgement ledger for the tags a
 * judgement concerns. Keeping the rule in one function means a tag the ledger
 * accepts is always one the tag service could store or look up.
 */

/**
 * Tag-text prefixes reserved for machine ingestion sources. A human write
 * whose tag starts with one of these is rejected so an operator cannot forge
 * a source's assertion (an `ofac:sdn` tag with no OFAC provenance behind it);
 * only `syncSource` writes them. Matching is case-insensitive because tags are
 * stored as typed, and `OFAC:sdn` would otherwise slip past the guard while
 * reading identically to the reserved form.
 *
 * `market:` belongs to the `trp-resource-markets` plugin, which publishes
 * `market:<slug>:<role>` on the addresses its rental market examiners
 * watch, under the source id `rental-markets`. It is a
 * label rather than a risk marker, so unlike the other three it earns no
 * warning on the address chip; it is reserved so a hand-written tag cannot
 * claim an address takes part in a market the pipeline never found it in.
 * The tag records that observed association only, never who owns the
 * address.
 */
export const RESERVED_TAG_PREFIXES: readonly string[] = ['ofac:', 'usdt:', 'chainalysis:', 'market:'];

/** Longest tag text accepted; keeps the vocabulary index-friendly and displayable. */
export const MAX_TAG_LENGTH = 64;

/**
 * Enforce tag shape: non-empty trimmed text within the length ceiling,
 * comma-free, and — unless the caller allows them — free of the reserved
 * machine-source prefixes. The exemption is a flag rather than a second
 * validator so there remains exactly one place where tag text is checked.
 *
 * The comma rule exists because the read surface (`parseList` in the user
 * controller) treats commas as the array delimiter in `?tags=x,y`, so a
 * stored comma-bearing tag would be unretrievable by `/by-tag`. The
 * reserved-prefix rule exists because a human typing `ofac:sdn` would
 * manufacture a sanctions claim with no provenance behind it.
 *
 * @param tag - Raw caller input.
 * @param options - `allowReserved` is set by `syncSource`'s validation, by
 *                  tag-value reads, and by the judgement ledger, the paths for
 *                  which reserved prefixes are legitimate input.
 * @returns The trimmed, validated tag.
 */
export function requireTagText(tag: string | undefined, options?: { allowReserved?: boolean }): string {
    const trimmed = String(tag ?? '').trim();
    if (trimmed.length === 0 || trimmed.length > MAX_TAG_LENGTH) {
        throw new Error(`Invalid tag: must be 1-${MAX_TAG_LENGTH} characters`);
    }
    if (trimmed.includes(',')) {
        throw new Error('Invalid tag: commas are not allowed');
    }
    if (!options?.allowReserved) {
        const lowered = trimmed.toLowerCase();
        const reserved = RESERVED_TAG_PREFIXES.find((prefix) => lowered.startsWith(prefix));
        if (reserved) {
            throw new Error(`Invalid tag: the '${reserved}' prefix is reserved for machine sources`);
        }
    }
    return trimmed;
}
