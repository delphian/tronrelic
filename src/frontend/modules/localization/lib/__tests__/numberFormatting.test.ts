/**
 * @fileoverview Tests for the shared number formatter and a guard that keeps
 * public frontend code from formatting numbers with no locale.
 *
 * A call such as `value.toLocaleString()` follows the server's default locale
 * during server rendering and the visitor's browser settings after hydration,
 * so the page breaks hydration for anyone whose browser is not set to English.
 * The guard scans the public frontend source and fails on any such call, which
 * is how the rule is enforced in continuous integration.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { formatNumber } from '@/types';

/** Root of the frontend source tree, four levels above this test. */
const FRONTEND_ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../../..');

/** A number or date formatted with no locale, or with `undefined` as the locale. */
const LOCALE_LESS_CALL = /\.toLocaleString\(\s*(?:undefined\s*)?[,)]|new Intl\.NumberFormat\(\s*(?:undefined\s*)?[,)]/;

/**
 * Paths, relative to the frontend root, the guard does not scan.
 *
 * Admin pages stay in English and are out of scope for the public fix, and
 * `ClientTime` formats dates only after the page has hydrated, which is the
 * sanctioned way to show a visitor their local time.
 */
const EXCLUDED_PREFIXES = [
    '.next/',
    'node_modules/',
    'app/[lang]/(site)/(core)/system/',
    'modules/database/',
    'modules/logs/',
    'components/ui/ClientTime.tsx'
];

/** True when a path belongs to admin-only code or another exclusion above. */
function isExcluded(path: string): boolean {
    return EXCLUDED_PREFIXES.some(prefix => path.startsWith(prefix))
        || path.includes('/admin/')
        || path.includes('/__tests__/')
        || path.endsWith('.stories.tsx');
}

/**
 * List every public TypeScript source file under the frontend root.
 *
 * Walks the tree by hand rather than with a recursive listing, so excluded
 * directories such as `.next`, which holds a full copy of the build, are
 * skipped before they are read.
 *
 * @param directory - Path relative to the frontend root to start from; empty for the root.
 * @returns Paths relative to the frontend root, with forward slashes.
 */
function listPublicSourceFiles(directory = ''): string[] {
    const files: string[] = [];
    for (const entry of readdirSync(join(FRONTEND_ROOT, directory), { withFileTypes: true })) {
        const path = directory === '' ? entry.name : `${directory}/${entry.name}`;
        if (entry.isDirectory()) {
            if (!isExcluded(`${path}/`)) {
                files.push(...listPublicSourceFiles(path));
            }
        } else if (/\.(ts|tsx)$/.test(path) && !path.endsWith('.d.ts') && !isExcluded(path)) {
            files.push(path);
        }
    }

    return files;
}

describe('formatNumber', () => {
    it('writes the same text as toLocaleString in English by default', () => {
        expect(formatNumber(1234567.891, 'en')).toBe('1,234,567.891');
    });

    it('uses the grouping and decimal mark of the language', () => {
        expect(formatNumber(1234567.5, 'vi')).toBe('1.234.567,5');
        expect(formatNumber(1234.5, 'en')).toBe('1,234.5');
    });

    it('rounds the integer style to a whole number whatever digits are asked for', () => {
        expect(formatNumber(1234.6, 'en', { style: 'integer', maximumFractionDigits: 2 })).toBe('1,235');
    });

    it('writes a fraction as a percentage', () => {
        expect(formatNumber(0.256, 'en', { style: 'percent', maximumFractionDigits: 1 })).toBe('25.6%');
    });

    it('abbreviates large figures in the compact style', () => {
        expect(formatNumber(1_234_567, 'en', { style: 'compact', maximumFractionDigits: 1 })).toBe('1.2M');
    });

    it('writes ids as plain digits in every language, so they can be copied', () => {
        expect(formatNumber(78_123_456, 'en', { style: 'id' })).toBe('78123456');
        expect(formatNumber(78_123_456, 'vi', { style: 'id' })).toBe('78123456');
        expect(formatNumber(12345678901234567890n, 'ru', { style: 'id' })).toBe('12345678901234567890');
    });

    it('keeps fraction-digit options apart in its cache', () => {
        expect(formatNumber(1.23456, 'en', { maximumFractionDigits: 1 })).toBe('1.2');
        expect(formatNumber(1.23456, 'en', { maximumFractionDigits: 4 })).toBe('1.2346');
    });
});

describe('public frontend number formatting', () => {
    it('never formats with no locale', () => {
        const offenders: string[] = [];
        for (const path of listPublicSourceFiles()) {
            const lines = readFileSync(join(FRONTEND_ROOT, path), 'utf8').split('\n');
            lines.forEach((line, index) => {
                if (LOCALE_LESS_CALL.test(line)) {
                    offenders.push(`${path}:${index + 1}`);
                }
            });
        }

        // Format through useNumberFormat() in a component, or formatNumber()
        // from @/types elsewhere, so the server and the browser agree.
        expect(offenders).toEqual([]);
    });
});
