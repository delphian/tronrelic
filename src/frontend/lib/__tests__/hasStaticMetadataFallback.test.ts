/**
 * Static metadata fallback tests.
 *
 * When a plugin page's metadata fetcher throws, the catch-all route serves the
 * page only if its static fields can still give it a title, a description, and
 * its own canonical link. Otherwise the page would go out with the home page's
 * metadata, which tells a search engine the URL copies the home page. These
 * lock in which declarations count as a usable fallback.
 */
import { describe, it, expect } from 'vitest';
import { hasStaticMetadataFallback } from '../hasStaticMetadataFallback';

describe('hasStaticMetadataFallback', () => {
    it('accepts a declaration with both a title and a description', () => {
        expect(hasStaticMetadataFallback({ title: 'Energy Markets', description: 'Compare energy prices.' })).toBe(true);
    });

    it('refuses a declaration with neither field, as on a wildcard page that relies on its fetcher', () => {
        expect(hasStaticMetadataFallback({})).toBe(false);
    });

    it('refuses a declaration missing one of the two fields', () => {
        expect(hasStaticMetadataFallback({ title: 'Energy Markets' })).toBe(false);
        expect(hasStaticMetadataFallback({ description: 'Compare energy prices.' })).toBe(false);
    });

    it('refuses empty strings, which build no usable metadata either', () => {
        expect(hasStaticMetadataFallback({ title: '', description: 'Compare energy prices.' })).toBe(false);
        expect(hasStaticMetadataFallback({ title: 'Energy Markets', description: '' })).toBe(false);
    });
});
