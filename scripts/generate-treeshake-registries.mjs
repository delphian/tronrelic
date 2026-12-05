/**
 * Generates the tree-shake registries: modules that import only the parts of
 * a library this deployment uses.
 *
 * Some libraries are looked up by a name chosen at runtime, such as the flag
 * an administrator picks for a language. Code like that has to import the
 * whole library, and the bundler cannot drop any of it. A deployment lists
 * the names it supports in `configs/treeshake/<library>.json`, and this
 * script writes registry modules that import only those names. The production
 * lists live in the ops repository, whose CI copies them into
 * `configs/treeshake/` before the image build. See `configs/treeshake/README.md`.
 *
 * - A missing list, or `"include": "*"`, bundles the whole library.
 * - An unknown name, an unknown key, or a list for a library with no adapter
 *   stops the script and writes nothing, so a typo cannot silently drop a flag.
 * - `--check <dir>` checks the lists in `<dir>` and writes nothing.
 *
 * Usage:
 *   node scripts/generate-treeshake-registries.mjs
 *   node scripts/generate-treeshake-registries.mjs --check ../configs/treeshake
 */

import { promises as fs, realpathSync } from 'fs';
import { dirname, join, relative, resolve } from 'path';
import { fileURLToPath } from 'url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Folder the build reads this deployment's lists from. */
export const CONFIG_DIR = join(repoRoot, 'configs', 'treeshake');

/** The `include` value that keeps every export of a library. */
export const INCLUDE_ALL = '*';

/** Keys a list may contain. Anything else is reported, since it is most likely a typo. */
const ALLOWED_KEYS = new Set(['$schema', 'include']);

/** The committed schema, which sits beside the lists but is not one. */
const SCHEMA_FILE = 'treeshake.schema.json';

/**
 * Turn a library name into the identifier used for its import. A flag code
 * such as `GB-WLS` is not a valid identifier, so its hyphen becomes an
 * underscore, matching how the library names its own exports.
 *
 * @param {string} name - A name from a list.
 * @returns {string} The import identifier.
 */
function toIdentifier(name) {
    return name.replace(/-/g, '_');
}

/**
 * Header for a generated module, naming the script and the list it came
 * from, so a reader knows not to edit the file and where to change it.
 *
 * @param {string} source - Path of the list, or a note that none was found.
 * @param {string[] | null} names - The bundled names, or null when everything is bundled.
 * @returns {string} A doc comment block followed by a blank line.
 */
function generatedHeader(source, names) {
    const scope = names === null ? 'every export is bundled' : `${names.length} listed name(s) are bundled`;
    return [
        '/**',
        ' * AUTO-GENERATED FILE. DO NOT EDIT.',
        ' *',
        ` * Produced by scripts/generate-treeshake-registries.mjs from ${source};`,
        ` * ${scope}. Change the list and run \`npm run generate:treeshake\` instead.`,
        ' */',
        ''
    ].join('\n');
}

/**
 * Build the frontend module that maps each bundled flag to its SVG markup.
 * With a list, each flag is imported from its own file, so the bundle holds
 * exactly those flags without relying on the minifier to drop the rest.
 *
 * @param {string[] | null} names - Codes to bundle, or null for every flag.
 * @param {string} source - Where the list came from, for the header.
 * @returns {string} TypeScript source.
 */
function renderFlagSvgs(names, source) {
    let body;
    if (names === null) {
        body = [
            "import * as flagSvgs from 'country-flag-icons/string/3x2';",
            '',
            '/** SVG markup for every flag, keyed by export name (`GB_WLS` for `GB-WLS`). */',
            'export const countryFlagSvgs: Readonly<Record<string, string>> = { ...flagSvgs };'
        ];
    } else {
        const identifiers = names.map(toIdentifier);
        body = [
            ...names.map((name, index) => `import ${identifiers[index]} from 'country-flag-icons/string/3x2/${name}';`),
            '',
            '/** SVG markup for each listed flag, keyed by export name (`GB_WLS` for `GB-WLS`). */',
            `export const countryFlagSvgs: Readonly<Record<string, string>> = { ${identifiers.join(', ')} };`
        ];
    }
    return `${generatedHeader(source, names)}\n${body.join('\n')}\n`;
}

/**
 * Build the backend module listing the codes the frontend has a flag for, so
 * the localization module refuses a flag the frontend would not draw.
 *
 * @param {string[] | null} names - Codes to bundle, or null for every flag.
 * @param {string} source - Where the list came from, for the header.
 * @returns {string} TypeScript source.
 */
function renderSupportedFlags(names, source) {
    let body;
    if (names === null) {
        body = [
            "import { countries } from 'country-flag-icons';",
            '',
            '/** Codes the frontend has a flag for: every code the library has. */',
            'export const supportedCountryFlags: ReadonlySet<string> = new Set(countries);'
        ];
    } else {
        body = [
            '/** Codes the frontend has a flag for: the ones the list names. */',
            `export const supportedCountryFlags: ReadonlySet<string> = new Set([${names.map(name => `'${name}'`).join(', ')}]);`
        ];
    }
    return `${generatedHeader(source, names)}\n${body.join('\n')}\n`;
}

/**
 * Adapter for `country-flag-icons`, the flags `CountryFlag` draws in the
 * language switcher, the world clocks widget, and the Languages tab.
 *
 * - Names are the codes the library's `countries` export holds, which are the
 *   codes administrators type: `ES`, or `GB-WLS` for a subdivision.
 * - The backend gets the same list as the frontend, so an administrator cannot
 *   save a flag the build left out.
 */
export const countryFlagIconsAdapter = {
    library: 'country-flag-icons',

    /**
     * Flags core code shows whatever the list says. The language switcher
     * shows the United Kingdom flag for English, which has no language record
     * an administrator could set a flag on.
     */
    alwaysInclude: ['GB'],

    /**
     * List every name the library exports, so a list can be checked against it.
     *
     * @returns {Promise<string[]>} Every flag code the library has.
     */
    async listNames() {
        const { countries } = await import('country-flag-icons');
        return countries;
    },

    /**
     * Build the frontend and backend registries for a set of flags.
     *
     * @param {string[] | null} names - Codes to bundle, or null to bundle every flag.
     * @param {string} source - Where the list came from, quoted in each file's header.
     * @returns {Array<{ path: string, content: string }>} The files to write.
     */
    render(names, source) {
        return [
            {
                path: join(repoRoot, 'src', 'frontend', 'components', 'ui', 'CountryFlag', 'countryFlagSvgs.generated.ts'),
                content: renderFlagSvgs(names, source)
            },
            {
                path: join(repoRoot, 'src', 'backend', 'lib', 'supportedCountryFlags.generated.ts'),
                content: renderSupportedFlags(names, source)
            }
        ];
    }
};

/**
 * Every library the generator can shake. Adding a library means adding an
 * adapter here and pointing the code that uses the library at the registry
 * the adapter writes; a deployment then limits it by adding a list.
 */
export const ADAPTERS = [countryFlagIconsAdapter];

/**
 * Suggest the correctly cased name when a list entry differs only in case,
 * since a lower-case code such as `es` is the likeliest mistake.
 *
 * @param {string} name - The entry that matched nothing.
 * @param {string[]} knownNames - Every name the library exports.
 * @returns {string} A sentence to append to the error, or an empty string.
 */
function caseHint(name, knownNames) {
    const match = knownNames.find(known => known.toLowerCase() === name.toLowerCase());
    return match ? ` Names are case-sensitive; did you mean "${match}"?` : '';
}

/**
 * Check the `include` value of a parsed list and work out the names it keeps.
 *
 * @param {unknown} include - The value of the list's `include` key.
 * @param {string} label - Path shown in error messages.
 * @param {{ library: string, alwaysInclude: string[] }} adapter - The library the list is for.
 * @param {string[] | null} knownNames - Every name the library exports, or null when it is not installed and names cannot be checked.
 * @returns {{ names: string[] | null, errors: string[] }} Sorted unique names with the adapter's required ones added, or null for everything.
 */
function readInclude(include, label, adapter, knownNames) {
    const errors = [];
    let names = null;
    if (Array.isArray(include)) {
        const known = knownNames === null ? null : new Set(knownNames);
        for (const name of include) {
            if (typeof name !== 'string') {
                errors.push(`${label}: every name in "include" must be text, not ${JSON.stringify(name)}.`);
            } else if (known !== null && !known.has(name)) {
                errors.push(`${label}: "${name}" is not an export of ${adapter.library}.${caseHint(name, knownNames)}`);
            }
        }
        const listed = include.filter(name => typeof name === 'string' && (known === null || known.has(name)));
        names = [...new Set([...listed, ...adapter.alwaysInclude])].sort();
    } else if (include === undefined) {
        errors.push(`${label}: "include" is missing. Use "${INCLUDE_ALL}" to bundle everything, or list the names to keep.`);
    } else if (include !== INCLUDE_ALL) {
        errors.push(`${label}: "include" must be "${INCLUDE_ALL}" or a list of names.`);
    }
    return { names, errors };
}

/**
 * Check one list file's text against an adapter's names.
 *
 * @param {string} text - The file's contents.
 * @param {string} label - Path shown in error messages.
 * @param {{ library: string, alwaysInclude: string[] }} adapter - The library the list is for.
 * @param {string[] | null} knownNames - Every name the library exports, or null to check only the list's shape.
 * @returns {{ names: string[] | null, errors: string[] }} The names to bundle (null for everything) and any problems found.
 */
export function validateList(text, label, adapter, knownNames) {
    let result = { names: null, errors: [] };
    let parsed;
    try {
        parsed = JSON.parse(text);
    } catch (error) {
        result.errors.push(`${label}: not valid JSON (${error.message}).`);
    }
    if (result.errors.length === 0) {
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
            result.errors.push(`${label}: expected an object such as { "include": ["ES", "BR"] }.`);
        } else {
            const keyErrors = Object.keys(parsed)
                .filter(key => !ALLOWED_KEYS.has(key))
                .map(key => `${label}: unexpected key "${key}". A list has only "include" and an optional "$schema".`);
            const included = readInclude(parsed.include, label, adapter, knownNames);
            result = { names: included.names, errors: [...keyErrors, ...included.errors] };
        }
    }
    return result;
}

/**
 * List the list files in a folder, leaving out the schema and the committed
 * `*.example.json` samples. A missing folder holds no lists.
 *
 * @param {string} configDir - Folder to read.
 * @returns {Promise<string[]>} File names such as `country-flag-icons.json`, sorted.
 */
async function listListFiles(configDir) {
    let fileNames = [];
    try {
        fileNames = await fs.readdir(configDir);
    } catch (error) {
        if (error.code !== 'ENOENT') {
            throw error;
        }
    }
    const lists = fileNames
        .filter(name => name.endsWith('.json') && !name.endsWith('.example.json') && name !== SCHEMA_FILE)
        .sort();
    return lists;
}

/**
 * Ask an adapter for its library's names, or report that the library is not
 * installed. The ops repository checks its lists against a fresh core clone
 * before `npm install` has run there, and that check can still catch a
 * misspelt key or a list for an unknown library without the library itself.
 *
 * @param {{ listNames: () => Promise<string[]> }} adapter - The library to ask.
 * @param {boolean} allowMissing - Whether a library that is not installed is acceptable.
 * @returns {Promise<string[] | null>} The names, or null when the library is missing and that is allowed.
 */
async function listKnownNames(adapter, allowMissing) {
    let names = null;
    try {
        names = await adapter.listNames();
    } catch (error) {
        if (!allowMissing || error?.code !== 'ERR_MODULE_NOT_FOUND') {
            throw error;
        }
    }
    return names;
}

/**
 * Read and check every list in a folder.
 *
 * @param {string} configDir - Folder holding `<library>.json` lists.
 * @param {typeof ADAPTERS} adapters - Libraries the generator knows how to shake.
 * @param {string} [labelBase] - Folder that paths in messages are written relative to.
 * @param {boolean} [allowMissingLibraries] - Check only a list's shape when its library is not installed, instead of failing. Generation never sets this, because it must know the names it writes.
 * @returns {Promise<{ lists: Map<string, { names: string[] | null, source: string }>, errors: string[], warnings: string[] }>} Each library's names and the list it came from, any problems found, and a note for each list whose names could not be checked.
 */
export async function loadLists(configDir, adapters, labelBase = process.cwd(), allowMissingLibraries = false) {
    const lists = new Map();
    const errors = [];
    const warnings = [];
    const byLibrary = new Map(adapters.map(adapter => [adapter.library, adapter]));
    for (const fileName of await listListFiles(configDir)) {
        const filePath = join(configDir, fileName);
        const label = relative(labelBase, filePath) || fileName;
        const library = fileName.slice(0, -'.json'.length);
        const adapter = byLibrary.get(library);
        if (adapter === undefined) {
            errors.push(`${label}: no tree-shake adapter for a library named "${library}". Known libraries: ${[...byLibrary.keys()].join(', ')}.`);
        } else {
            const knownNames = await listKnownNames(adapter, allowMissingLibraries);
            if (knownNames === null) {
                warnings.push(`${label}: ${library} is not installed here, so its names were not checked. The image build checks them.`);
            }
            const result = validateList(await fs.readFile(filePath, 'utf8'), label, adapter, knownNames);
            errors.push(...result.errors);
            lists.set(library, { names: result.names, source: label });
        }
    }
    return { lists, errors, warnings };
}

/**
 * Write a generated file only when its contents change, so a development
 * server watching the file does not restart for nothing.
 *
 * @param {string} filePath - Where to write.
 * @param {string} contents - The new contents.
 */
async function writeIfChanged(filePath, contents) {
    let existing = null;
    try {
        existing = await fs.readFile(filePath, 'utf8');
    } catch {
        await fs.mkdir(dirname(filePath), { recursive: true });
    }
    if (existing !== contents) {
        await fs.writeFile(filePath, contents, 'utf8');
    }
}

/**
 * Write every adapter's registries from the lists in a folder. Nothing is
 * written when any list has a problem, so a bad list cannot leave the build
 * with half of its registries updated.
 *
 * @param {string} configDir - Folder holding the lists.
 * @returns {Promise<{ errors: string[], summary: string[] }>} Problems found, and one line per library describing what it bundles.
 */
export async function generate(configDir) {
    const { lists, errors } = await loadLists(configDir, ADAPTERS, repoRoot);
    const summary = [];
    if (errors.length === 0) {
        for (const adapter of ADAPTERS) {
            const list = lists.get(adapter.library);
            const names = list === undefined ? null : list.names;
            const source = list === undefined
                ? `no list (${relative(repoRoot, join(configDir, `${adapter.library}.json`))} not found)`
                : list.source;
            for (const file of adapter.render(names, source)) {
                await writeIfChanged(file.path, file.content);
            }
            summary.push(`${adapter.library}: ${names === null ? 'every export' : names.join(', ')} (${source})`);
        }
    }
    return { errors, summary };
}

/**
 * Run the script: generate from `configs/treeshake/`, or check another folder
 * with `--check <dir>`. Problems are printed and set a failing exit code.
 *
 * @param {string[]} args - Command-line arguments after the script path.
 */
async function main(args) {
    const checkAt = args.indexOf('--check');
    let errors = [];
    if (checkAt !== -1) {
        const dir = args[checkAt + 1];
        const exists = dir !== undefined && await fs.stat(resolve(dir)).then(stat => stat.isDirectory(), () => false);
        if (!exists) {
            errors = [`--check needs an existing folder of lists, such as --check ../configs/treeshake (got ${dir ?? 'nothing'}).`];
        } else {
            const checked = await loadLists(resolve(dir), ADAPTERS, process.cwd(), true);
            errors = checked.errors;
            for (const warning of checked.warnings) {
                console.log(`⚠️  ${warning}`);
            }
            if (errors.length === 0) {
                console.log(`✅ Tree-shake lists in ${dir} are valid`);
            }
        }
    } else {
        const result = await generate(CONFIG_DIR);
        errors = result.errors;
        for (const line of result.summary) {
            console.log(`✅ Tree-shake ${line}`);
        }
    }
    for (const error of errors) {
        console.error(`❌ ${error}`);
    }
    if (errors.length > 0) {
        process.exitCode = 1;
    }
}

// Node loads a symlinked script from its real path, so the path it was run by
// is resolved the same way before comparing. Otherwise a run through a symlink
// would do nothing and exit 0, and a `--check` would pass without checking.
const invokedDirectly = process.argv[1] !== undefined
    && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1]));
if (invokedDirectly) {
    await main(process.argv.slice(2));
}
