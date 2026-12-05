/**
 * @fileoverview Look up a country flag's image by its code.
 *
 * This is the one place the frontend reads flags, so the flag component and
 * the callers that need to know whether a flag exists always agree.
 *
 * - The flags come from `countryFlagSvgs.generated.ts`, which
 *   `scripts/generate-treeshake-registries.mjs` writes from the deployment's
 *   list in `configs/treeshake/country-flag-icons.json`. With no list it holds
 *   every flag; with one it holds only the listed flags, so the bundle carries
 *   nothing else. See `configs/treeshake/README.md`.
 * - Registry keys are export names: upper case, with a subdivision's hyphen
 *   written as an underscore (`GB_WLS` for `GB-WLS`). The lookup accepts only
 *   the hyphen form callers type and store, so what resolves here is exactly
 *   what the backend accepts.
 * - Flags are SVG rather than emoji because Windows does not draw the emoji
 *   regional-indicator glyphs and shows the bare letters instead.
 */

import { countryFlagSvgs } from './countryFlagSvgs.generated';

/**
 * Find the image source for a country or subdivision flag, returning null
 * when this build has no flag for it, so a caller can fall back to text
 * instead of drawing nothing where the visitor expects a flag.
 *
 * Only the hyphen form of a subdivision code resolves. The registry is keyed
 * by export name, so the underscore form `GB_WLS` would otherwise match as
 * well, and a caller that treats a successful lookup as proof the code can be
 * stored would accept a value the backend refuses: the backend checks the
 * library's own code list, which spells subdivisions with a hyphen.
 *
 * @param code - Country code such as `ES`, or a subdivision code such as `GB-WLS`, in any letter case.
 * @returns A `data:` URL of the flag's SVG, or null for an empty code, an underscore-form code, or one this build does not include.
 */
export function resolveCountryFlag(code: string): string | null {
    const normalized = code.trim().toUpperCase();
    const svg: string | undefined = normalized.includes('_')
        ? undefined
        : countryFlagSvgs[normalized.replace(/-/g, '_')];
    const source = svg === undefined ? null : `data:image/svg+xml,${encodeURIComponent(svg)}`;
    return source;
}

/**
 * List the codes this build has a flag for, so the admin form can name them
 * when a tree-shake list limits the set.
 *
 * @returns Codes in the form administrators type, such as `GB-WLS`, sorted.
 */
export function listCountryFlags(): string[] {
    const codes = Object.keys(countryFlagSvgs).map(key => key.replace(/_/g, '-')).sort();
    return codes;
}
