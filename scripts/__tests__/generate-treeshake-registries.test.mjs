/**
 * @fileoverview Tests for the tree-shake generator's list checks and output.
 *
 * A deployment's lists are edited in the ops repository and first meet this
 * script inside the image build, so these tests pin the rules that stop a bad
 * list there: unknown names, keys, and libraries fail, and a valid list
 * produces registries that import nothing beyond the listed names.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { countryFlagIconsAdapter, loadLists, validateList } from '../generate-treeshake-registries.mjs';

/** A small stand-in for the library's code list, so each test reads plainly. */
const KNOWN_FLAGS = ['BR', 'ES', 'GB', 'GB-WLS', 'MX'];

/** Path the checks quote in their messages. */
const LABEL = 'configs/treeshake/country-flag-icons.json';

describe('validateList', () => {
    it('bundles everything when "include" is "*"', () => {
        const result = validateList('{ "include": "*" }', LABEL, countryFlagIconsAdapter, KNOWN_FLAGS);
        expect(result).toEqual({ names: null, errors: [] });
    });

    it('sorts and de-duplicates the names and adds the flag core always shows', () => {
        const result = validateList('{ "$schema": "./treeshake.schema.json", "include": ["MX", "ES", "MX"] }', LABEL, countryFlagIconsAdapter, KNOWN_FLAGS);
        expect(result).toEqual({ names: ['ES', 'GB', 'MX'], errors: [] });
    });

    it('reports a name the library does not export, with a hint when only the case is wrong', () => {
        const { errors } = validateList('{ "include": ["UK", "es"] }', LABEL, countryFlagIconsAdapter, KNOWN_FLAGS);
        expect(errors).toEqual([
            `${LABEL}: "UK" is not an export of country-flag-icons.`,
            `${LABEL}: "es" is not an export of country-flag-icons. Names are case-sensitive; did you mean "ES"?`
        ]);
    });

    it('reports an unexpected key, a missing "include", a wrong "include", and text that is not JSON', () => {
        expect(validateList('{ "exclude": ["BR"] }', LABEL, countryFlagIconsAdapter, KNOWN_FLAGS).errors).toEqual([
            `${LABEL}: unexpected key "exclude". A list has only "include" and an optional "$schema".`,
            `${LABEL}: "include" is missing. Use "*" to bundle everything, or list the names to keep.`
        ]);
        expect(validateList('{ "include": "all" }', LABEL, countryFlagIconsAdapter, KNOWN_FLAGS).errors)
            .toEqual([`${LABEL}: "include" must be "*" or a list of names.`]);
        expect(validateList('{ "include": [', LABEL, countryFlagIconsAdapter, KNOWN_FLAGS).errors[0])
            .toMatch(/^configs\/treeshake\/country-flag-icons\.json: not valid JSON/);
    });
});

describe('loadLists', () => {
    let dir;

    beforeEach(async () => {
        dir = await mkdtemp(join(tmpdir(), 'treeshake-'));
    });

    afterEach(async () => {
        await rm(dir, { recursive: true, force: true });
    });

    it('treats a missing folder as having no lists', async () => {
        const result = await loadLists(join(dir, 'absent'), [countryFlagIconsAdapter], dir);
        expect(result.lists.size).toBe(0);
        expect(result.errors).toEqual([]);
    });

    it('skips the schema and example files, and reports a list for a library with no adapter', async () => {
        await writeFile(join(dir, 'treeshake.schema.json'), '{}');
        await writeFile(join(dir, 'country-flag-icons.example.json'), '{ "include": ["XX"] }');
        await writeFile(join(dir, 'lucide.json'), '{ "include": "*" }');
        const result = await loadLists(dir, [countryFlagIconsAdapter], dir);
        expect(result.lists.size).toBe(0);
        expect(result.errors).toEqual(['lucide.json: no tree-shake adapter for a library named "lucide". Known libraries: country-flag-icons.']);
    });

    it('checks a list against the codes the installed library really has', async () => {
        await writeFile(join(dir, 'country-flag-icons.json'), '{ "include": ["BR", "GB-WLS", "ZZ"] }');
        const result = await loadLists(dir, [countryFlagIconsAdapter], dir);
        expect(result.errors).toEqual(['country-flag-icons.json: "ZZ" is not an export of country-flag-icons.']);
        expect(result.lists.get('country-flag-icons').names).toEqual(['BR', 'GB', 'GB-WLS']);
    });

    /**
     * The ops repository checks its lists against a core clone before
     * `npm install` has run there. That check must still catch a bad shape,
     * and must not crash or pretend it checked the names.
     */
    it('checks only the shape when allowed to and the library is not installed, and fails otherwise', async () => {
        const notInstalled = {
            ...countryFlagIconsAdapter,
            listNames: async () => {
                throw Object.assign(new Error('Cannot find package'), { code: 'ERR_MODULE_NOT_FOUND' });
            }
        };
        await writeFile(join(dir, 'country-flag-icons.json'), '{ "include": ["ZZ"], "exclude": [] }');

        const result = await loadLists(dir, [notInstalled], dir, true);
        expect(result.errors).toEqual(['country-flag-icons.json: unexpected key "exclude". A list has only "include" and an optional "$schema".']);
        expect(result.warnings).toEqual(['country-flag-icons.json: country-flag-icons is not installed here, so its names were not checked. The image build checks them.']);

        await expect(loadLists(dir, [notInstalled], dir)).rejects.toThrow('Cannot find package');
    });
});

describe('countryFlagIconsAdapter.render', () => {
    it('imports only the listed flags, one file each, and gives the backend the same codes', () => {
        const [frontend, backend] = countryFlagIconsAdapter.render(['ES', 'GB', 'GB-WLS'], LABEL);
        expect(frontend.content).toContain("import GB_WLS from 'country-flag-icons/string/3x2/GB-WLS';");
        expect(frontend.content).toContain('= { ES, GB, GB_WLS };');
        expect(frontend.content).not.toContain("from 'country-flag-icons/string/3x2';");
        expect(backend.content).toContain("new Set(['ES', 'GB', 'GB-WLS'])");
        expect(backend.content).not.toContain("from 'country-flag-icons'");
    });

    it('imports the whole library when there is no list', () => {
        const [frontend, backend] = countryFlagIconsAdapter.render(null, 'no list');
        expect(frontend.content).toContain("import * as flagSvgs from 'country-flag-icons/string/3x2';");
        expect(backend.content).toContain("import { countries } from 'country-flag-icons';");
    });
});
