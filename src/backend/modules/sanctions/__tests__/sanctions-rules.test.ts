/**
 * @fileoverview Tests for the shared rules in `@/types` the sanctions module
 * depends on: `resolveSanctionsState` and the country and region normalizers
 * the traffic module also uses.
 */

import { describe, it, expect } from 'vitest';
import type { ISanctionsPublicConfig } from '@/types';
import { normalizeCountryCode, normalizeRegionCode, resolveSanctionsState } from '@/types';

/** Settings with the check on and one entry in each list. */
const ON: ISanctionsPublicConfig = { enabled: true, restrictUnknownLocation: true, countries: ['IR'], regions: ['UA-43'] };

describe('normalizeCountryCode', () => {
    it('upper-cases real codes and turns sentinels and junk into null', () => {
        expect(normalizeCountryCode(' ir ')).toBe('IR');
        expect(normalizeCountryCode('XX')).toBeNull();
        expect(normalizeCountryCode('T1')).toBeNull();
        expect(normalizeCountryCode('IRN')).toBeNull();
        expect(normalizeCountryCode(undefined)).toBeNull();
    });
});

describe('normalizeRegionCode', () => {
    it('prefixes a bare region code with the country', () => {
        expect(normalizeRegionCode('UA', '43')).toBe('UA-43');
        expect(normalizeRegionCode('us', 'tx')).toBe('US-TX');
    });

    it('accepts a full code only when its prefix matches the country', () => {
        expect(normalizeRegionCode('GB', 'GB-ENG')).toBe('GB-ENG');
        expect(normalizeRegionCode('RU', 'UA-43')).toBeNull();
    });

    it('returns null without a usable country or region', () => {
        expect(normalizeRegionCode(undefined, '43')).toBeNull();
        expect(normalizeRegionCode('XX', '43')).toBeNull();
        expect(normalizeRegionCode('UA', '')).toBeNull();
        expect(normalizeRegionCode('UA', 'not a region')).toBeNull();
    });
});

describe('resolveSanctionsState', () => {
    it('restricts nobody while switched off', () => {
        const state = resolveSanctionsState({ ...ON, enabled: false }, 'IR', null);
        expect(state.restricted).toBe(false);
        expect(state.country).toBe('IR');
    });

    it('restricts a listed country', () => {
        expect(resolveSanctionsState(ON, 'ir', null)).toEqual({ restricted: true, reason: 'country', matched: 'IR', country: 'IR', region: null });
    });

    it('restricts a listed region inside an unlisted country, and not its neighbours', () => {
        expect(resolveSanctionsState(ON, 'UA', '43')).toMatchObject({ restricted: true, reason: 'region', matched: 'UA-43' });
        expect(resolveSanctionsState(ON, 'UA', '30').restricted).toBe(false);
    });

    it('never restricts on a missing region header alone', () => {
        expect(resolveSanctionsState(ON, 'UA', undefined).restricted).toBe(false);
    });

    it('follows the unknown-location setting for a missing country, XX, and Tor', () => {
        for (const country of [undefined, 'XX', 'T1']) {
            expect(resolveSanctionsState(ON, country, null)).toMatchObject({ restricted: true, reason: 'unknown-location' });
            expect(resolveSanctionsState({ ...ON, restrictUnknownLocation: false }, country, null).restricted).toBe(false);
        }
    });
});
