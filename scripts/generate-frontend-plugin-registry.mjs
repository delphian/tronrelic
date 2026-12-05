/**
 * Generates the frontend's plugin registries from the plugins under src/plugins.
 *
 * Core cannot import plugins by name, because which plugins exist is decided
 * per deployment by plugins.json. This script scans the directory before every
 * build and writes three modules:
 *
 * - `plugins.generated.ts` imports each plugin's `frontend.ts`, with its page
 *   components. Only the browser bundle's plugin registry imports it.
 * - `pluginPages.generated.ts` imports each plugin's `pages.ts`, the page
 *   declarations without components. The server-side page registry imports
 *   it, so the server never reaches a page component.
 * - `widgets.generated.ts` loads each plugin's widgets on demand.
 *
 * It also mirrors each plugin's `src/frontend/public/` into the frontend's
 * public folder.
 */
import { promises as fs } from 'fs';
import { dirname, join, relative } from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const repoRoot = join(__dirname, '..');
const pluginsRoot = join(repoRoot, 'src', 'plugins');
const outputPath = join(repoRoot, 'src', 'frontend', 'components', 'plugins', 'plugins.generated.ts');
const pagesOutputPath = join(repoRoot, 'src', 'frontend', 'components', 'plugins', 'pluginPages.generated.ts');
const widgetsOutputPath = join(repoRoot, 'src', 'frontend', 'components', 'widgets', 'widgets.generated.ts');
const publicAssetsOutputRoot = join(repoRoot, 'src', 'frontend', 'public', 'plugins');
const outputDir = dirname(outputPath);
const widgetsOutputDir = dirname(widgetsOutputPath);

/**
 * Discovers plugin directories with frontend entry points.
 *
 * Accepts either a raw `src/frontend/frontend.ts` (legacy, core transpiles) or
 * a `package.json` with an `exports."./frontend"` field that points at a
 * compiled artifact (self-built plugins). The exports field is checked first
 * so an opted-in plugin wins even if the raw TS entry still exists.
 */
async function discoverPluginDirectories() {
    const directories = [];
    const entries = await fs.readdir(pluginsRoot, { withFileTypes: true });

    for (const entry of entries) {
        if (!entry.isDirectory()) {
            continue;
        }

        const directory = join(pluginsRoot, entry.name);

        // Skip plugins that don't exist (e.g., private submodules not initialized)
        try {
            await fs.access(directory);
        } catch {
            console.log(`⏭️  Skipping ${entry.name} (directory not found - may be uninitialized submodule)`);
            continue;
        }

        if (await hasFrontendEntry(directory)) {
            directories.push(directory);
        }
    }

    return directories;
}

/**
 * Returns true if the plugin ships a frontend entry.
 *
 * Matches the two shapes the generator supports: a legacy raw TS entry at
 * `src/frontend/frontend.ts`, or a `package.json` that declares a frontend
 * export via the `exports` map.
 *
 * Errors from `resolveFrontendEntry` (e.g., declared compiled export missing
 * its built artifact) propagate intentionally so the operator sees the real
 * failure instead of silently falling back to a legacy TS entry.
 */
async function hasFrontendEntry(directory) {
    const entry = await resolveFrontendEntry(directory);
    if (entry) {
        return true;
    }
    try {
        await fs.access(join(directory, 'src', 'frontend', 'frontend.ts'));
        return true;
    } catch {
        return false;
    }
}

/**
 * Resolves a package export entry to an absolute path on disk.
 *
 * Accepts either a string shortcut or a conditions object, preferring the
 * `import` condition (falls through to `default` and `require` for tolerance).
 * Returns null when the subpath isn't declared or the pointed-at file doesn't
 * exist — callers decide whether to fall back to a legacy source path.
 *
 * Callers may pass an already-parsed `packageJson` to avoid a redundant read
 * when the outer loop has already loaded it.
 *
 * Fails fast when the declared path has a compiled extension (.js/.mjs/.cjs)
 * but the file is missing. Silently falling back to a legacy TS entry in that
 * case is dangerous: `next.config.mjs` classifies compiled-mode purely on the
 * declared extension, so the generator and Next would disagree and webpack
 * would choke importing un-transpiled TS. Throwing here surfaces "you forgot
 * to run the plugin's build" as a clear error instead.
 */
async function resolveExportEntry(directory, subpath, packageJson) {
    if (!packageJson) {
        const packageJsonPath = join(directory, 'package.json');
        try {
            packageJson = await readJson(packageJsonPath);
        } catch {
            return null;
        }
    }

    const exportsField = packageJson.exports;
    if (!exportsField || typeof exportsField !== 'object') {
        return null;
    }

    const entry = exportsField[subpath];
    if (!entry) {
        return null;
    }

    const relativePath = typeof entry === 'string'
        ? entry
        : (entry.import || entry.default || entry.require || null);

    if (!relativePath) {
        return null;
    }

    const absolutePath = join(directory, relativePath);
    const isCompiled = /\.(js|mjs|cjs)$/.test(relativePath);
    try {
        await fs.access(absolutePath);
    } catch {
        if (isCompiled) {
            throw new Error(
                `Plugin at ${directory} declares compiled export "${subpath}" -> "${relativePath}" ` +
                `but the file does not exist. Run \`npm run build\` inside the plugin before ` +
                `\`npm run generate:plugins\`.`
            );
        }
        return null;
    }
    return absolutePath;
}

/**
 * Resolves the frontend entry the generator should import for a plugin.
 *
 * Prefers `exports."./frontend"` from the plugin's package.json so self-built
 * plugins can point at compiled output. Returns null when no exports-based
 * entry is declared; callers fall back to `src/frontend/frontend.ts`.
 */
async function resolveFrontendEntry(directory, packageJson) {
    return resolveExportEntry(directory, './frontend', packageJson);
}

/**
 * Resolves the page declarations entry the server-side registry imports for
 * a plugin.
 *
 * Prefers `exports."./frontend/pages"`, so a compiled plugin points at its
 * built `dist/frontend/pages.js`, and falls back to `src/frontend/pages.ts`
 * for a plugin core still transpiles. Returns null when the plugin ships
 * neither; the caller then falls back to the frontend entry and warns.
 *
 * A compiled frontend with a raw TypeScript pages entry is refused, because
 * `next.config.mjs` stops transpiling a plugin as soon as its `./frontend`
 * export is compiled, and webpack would then fail on the untranspiled file
 * with an error that does not name the cause.
 *
 * @param {string} directory - The plugin's root directory.
 * @param {object} packageJson - The plugin's parsed package.json.
 * @param {boolean} frontendIsCompiled - Whether the plugin's `./frontend`
 *   export points at a compiled file.
 * @returns {Promise<string | null>} The absolute path of the pages entry, or
 *   null when the plugin declares none.
 */
async function resolvePagesEntry(directory, packageJson, frontendIsCompiled) {
    let entry = await resolveExportEntry(directory, './frontend/pages', packageJson);
    if (!entry) {
        const legacyEntry = join(directory, 'src', 'frontend', 'pages.ts');
        try {
            await fs.access(legacyEntry);
            entry = legacyEntry;
        } catch {
            entry = null;
        }
    }
    if (entry && frontendIsCompiled && !/\.(js|mjs|cjs)$/.test(entry)) {
        throw new Error(
            `Plugin at ${directory} ships a compiled frontend but its page declarations entry is ` +
            `"${relative(directory, entry)}". Compile src/frontend/pages.ts with the rest of the ` +
            `frontend and point exports."./frontend/pages" at dist/frontend/pages.js.`
        );
    }
    return entry;
}

/**
 * Turns an absolute entry path into the specifier a generated module in
 * `fromDir` imports it by.
 *
 * TypeScript extensions are stripped, matching how core's own sources import
 * TS files. Compiled entries keep their `.js` extension so Node and webpack
 * resolve the built artifact as-is.
 *
 * @param {string} fromDir - Directory of the generated module.
 * @param {string} entry - Absolute path of the plugin entry.
 * @returns {string} A relative import specifier.
 */
function toImportSpecifier(fromDir, entry) {
    const relativeImportPath = relative(fromDir, entry).replace(/\\/g, '/');
    const sanitizedImportPath = relativeImportPath.startsWith('.')
        ? relativeImportPath
        : `./${relativeImportPath}`;
    return sanitizedImportPath.replace(/\.(ts|tsx)$/, '');
}

/**
 * Resolves the widgets entry the generator should import for a plugin.
 *
 * Mirrors the frontend-entry resolver. Self-built plugins advertise a compiled
 * widget registry via `exports."./frontend/widgets"`; legacy plugins keep
 * shipping raw TS at `src/frontend/widgets/index.ts`.
 */
async function resolveWidgetsEntry(directory, packageJson) {
    return resolveExportEntry(directory, './frontend/widgets', packageJson);
}

/**
 * Reads a JSON file from disk.
 *
 * It loads the file contents and parses them so that callers can obtain structured metadata. This allows the generator to reuse package manifest data without duplicating schema knowledge.
 */
async function readJson(filePath) {
    const contents = await fs.readFile(filePath, 'utf8');
    return JSON.parse(contents);
}

/**
 * Extracts the plugin identifier from its manifest.
 *
 * The id this returns is load-bearing at runtime rather than a label: the
 * widget registry keys each plugin's loader by it, and the backend names that
 * same id on every widget it places, so a key that disagrees with the
 * evaluated manifest id makes every widget from that plugin resolve to
 * nothing in production. The generator reads `manifest.ts` as text and cannot
 * evaluate a constant expression such as `id: PLUGIN_ID`, so a manifest that
 * does not state its id as a string literal stops the generation run with a
 * clear message instead of quietly falling back to the package-name suffix.
 *
 * A manifest file that is absent altogether still uses the fallback, because
 * a plugin shipping no `src/manifest.ts` has no id that could disagree.
 *
 * @param manifestPath - The plugin's `src/manifest.ts`, read as text because
 *   the generator cannot execute TypeScript.
 * @param fallbackId - The package-name suffix, used only when no manifest
 *   file exists on disk.
 * @returns The manifest's literal id, or the fallback when there is no
 *   manifest to read.
 */
async function readPluginId(manifestPath, fallbackId) {
    let contents = null;
    try {
        contents = await fs.readFile(manifestPath, 'utf8');
    } catch {
        // No manifest on disk, so the caller's fallback identifier is all there is.
    }

    let pluginId = fallbackId;
    if (contents !== null) {
        const match = contents.match(/\bid\s*:\s*['"]([^'\"]+)['"]/);
        if (!match || !match[1]) {
            throw new Error(
                `Plugin manifest at ${manifestPath} does not state its id as a string literal. ` +
                `The registry generators read the id from the file's text and cannot evaluate an ` +
                `expression, and the widget loader registry is keyed by that id, so write ` +
                `\`id: 'my-plugin'\` directly in the manifest.`
            );
        }
        pluginId = match[1];
    }

    return pluginId;
}

/**
 * Collects plugin metadata for code generation.
 *
 * It merges manifest identifiers with absolute file paths to produce import targets. This avoids redundant filesystem scans when rendering the registry.
 *
 * Also classifies each entry as compiled (.js/.mjs/.cjs) or raw TS (.ts/.tsx),
 * so a compiled entry gets the `.d.ts` sidecar the root tsconfig needs, and
 * records the plugin's page declarations entry, or null when it ships none.
 */
async function collectPluginMetadata() {
    const directories = await discoverPluginDirectories();
    const metadata = [];

    for (const directory of directories) {
        const packageJsonPath = join(directory, 'package.json');
        const manifestPath = join(directory, 'src', 'manifest.ts');
        const packageJson = await readJson(packageJsonPath);
        const resolvedEntry = await resolveFrontendEntry(directory, packageJson);
        const frontendEntry = resolvedEntry || join(directory, 'src', 'frontend', 'frontend.ts');
        const fallbackId = packageJson.name?.split('/').at(-1) || directory.split(/[\\/]/).at(-1);
        const pluginId = await readPluginId(manifestPath, fallbackId);
        const isCompiled = /\.(js|mjs|cjs)$/.test(frontendEntry);
        const pagesEntry = await resolvePagesEntry(directory, packageJson, isCompiled);

        metadata.push({
            id: pluginId,
            directoryName: directory.split(/[\\/]/).at(-1),
            importPath: toImportSpecifier(outputDir, frontendEntry),
            absoluteEntry: frontendEntry,
            isCompiled,
            pagesImportPath: pagesEntry ? toImportSpecifier(outputDir, pagesEntry) : null,
            pagesAbsoluteEntry: pagesEntry,
            pagesIsCompiled: pagesEntry ? /\.(js|mjs|cjs)$/.test(pagesEntry) : false
        });
    }

    return metadata;
}

/**
 * Header of `plugins.generated.ts`, shared by the populated and the empty
 * module so both describe the same import rule.
 */
const PLUGINS_MODULE_HEADER = `/**
 * AUTO-GENERATED FILE. DO NOT EDIT.
 *
 * This module is produced by scripts/generate-frontend-plugin-registry.mjs
 * and exposes a synchronous, statically-imported array of plugin frontends,
 * page components included.
 *
 * Only the browser bundle's plugin registry may import it. Next.js adds every
 * client component reachable from a server component's imports to that
 * route's first download, including the page components each plugin wraps in
 * next/dynamic, so importing this from a server component would send every
 * plugin's pages to every visitor. The client-only import below turns that
 * mistake into a build error. The server reads pluginPages.generated.ts.
 *
 * Every plugin module is imported under a namespace binding and the IPlugin
 * value is discovered via Object.values().find() at load time. Plugins whose
 * module exposes no IPlugin-shaped export are reported and dropped from the
 * resulting registry, never propagated as undefined into consumers.
 */
import 'client-only';
import type { IPlugin } from '@/types';

`;

/**
 * Renders the TypeScript source for the registry module.
 *
 * Generates synchronous static imports for every plugin's frontend entry file
 * and exports a `frontendPlugins` array. Static imports let PluginPageHandler
 * find a page during its first render, on the server's SSR pass and in the
 * browser alike, so a plugin page renders with no loading flash.
 *
 * Every plugin uses one import shape — namespace import (`import * as foo_module`)
 * — and the registry resolves the IPlugin via runtime discovery
 * (`Object.values().find(...)`). This contract is symmetric with the backend
 * loader at src/backend/loaders/plugins.generated.ts and removes the prior
 * default-import-only path that silently produced `undefined` whenever a plugin
 * forgot `export default`. Invalid plugins are skipped with a logged error
 * instead of poisoning the array — see `loadPluginCandidate` below.
 *
 * Plugin authors may use any named export. `export default` is permitted but
 * not required: the runtime walks Object.values for the first IPlugin-shaped
 * value. A `.d.ts` sidecar (see writeCompiledPluginTypes) supplies the IPlugin
 * type for TS module resolution so namespace imports on .js artifacts resolve
 * without allowJs.
 *
 * Each plugin's frontend.ts wraps its page components in next/dynamic, so in
 * the browser bundle each page is a chunk of its own that loads only when that
 * page renders.
 */
function renderModule(metadata) {
    if (metadata.length === 0) {
        const emptyBody = `export const frontendPlugins: IPlugin[] = [];\nexport const failedPluginLoads: ReadonlyArray<{ readonly pluginId: string; readonly reason: string }> = [];\n`;
        return `${PLUGINS_MODULE_HEADER}${emptyBody}`;
    }

    const staticImports = metadata
        .map(({ id, importPath }) => {
            const safeId = id.replace(/[^a-zA-Z0-9_]/g, '_');
            return `import * as ${safeId}_module from '${importPath}';`;
        })
        .join('\n');

    const candidateEntries = metadata
        .map(({ id }) => {
            const safeId = id.replace(/[^a-zA-Z0-9_]/g, '_');
            return `    { pluginId: ${JSON.stringify(id)}, module: ${safeId}_module as Record<string, unknown> },`;
        })
        .join('\n');

    const resolver = `interface IPluginCandidate {\n    pluginId: string;\n    module: Record<string, unknown>;\n}\n\ninterface ILoadFailure {\n    pluginId: string;\n    reason: string;\n}\n\n/**\n * Returns true when value has the minimum IPlugin shape: a manifest object\n * with non-empty string id and title. Looser than the full IPlugin type so a\n * plugin can lack optional surfaces (pages, menuItems, adminPages, component)\n * and still register — those are validated by downstream consumers.\n */\nfunction isIPluginShape(value: unknown): value is IPlugin {\n    if (typeof value !== 'object' || value === null) return false;\n    const v = value as Record<string, unknown>;\n    if (typeof v.manifest !== 'object' || v.manifest === null) return false;\n    const m = v.manifest as Record<string, unknown>;\n    return typeof m.id === 'string' && m.id.length > 0\n        && typeof m.title === 'string' && m.title.length > 0;\n}\n\n/**\n * Scans a plugin module for the IPlugin-shaped value and returns it. Returns\n * null and records a failure when no candidate is found — the alternative,\n * throwing, would crash module load and break every consumer of\n * frontendPlugins, which is exactly the failure mode this loader exists to\n * eliminate.\n */\nfunction loadPluginCandidate(\n    candidate: IPluginCandidate,\n    failures: ILoadFailure[]\n): IPlugin | null {\n    const found = Object.values(candidate.module).find(isIPluginShape);\n    if (!found) {\n        const reason = \`No IPlugin-shaped export found. Ensure frontend.ts exports a constant whose \\\`manifest\\\` has string \\\`id\\\` and \\\`title\\\`.\`;\n        failures.push({ pluginId: candidate.pluginId, reason });\n        console.error(\`[plugins.generated] Failed to load plugin '\${candidate.pluginId}': \${reason}\`);\n        return null;\n    }\n    if (found.manifest.id !== candidate.pluginId) {\n        console.warn(\n            \`[plugins.generated] Plugin '\${candidate.pluginId}' has manifest id '\${found.manifest.id}'; \` +\n            \`the directory id is canonical for registry lookups.\`\n        );\n    }\n    return found;\n}\n\nconst _pluginCandidates: IPluginCandidate[] = [\n${candidateEntries}\n];\n\nconst _loadFailures: ILoadFailure[] = [];\n\n/**\n * Every plugin whose module produced a valid IPlugin shape. Plugins whose\n * module is malformed are absent and surfaced via failedPluginLoads.\n */\nexport const frontendPlugins: IPlugin[] = _pluginCandidates\n    .map(c => loadPluginCandidate(c, _loadFailures))\n    .filter((p): p is IPlugin => p !== null);\n\n/**\n * Diagnostic record of plugins whose module failed validation at load time.\n * Surface via /system/plugins so operators can see broken registrations\n * without grepping logs.\n */\nexport const failedPluginLoads: ReadonlyArray<ILoadFailure> = _loadFailures;\n`;

    const body = `${staticImports}\n\n${resolver}`;

    return `${PLUGINS_MODULE_HEADER}${body}`;
}

/**
 * Header of `pluginPages.generated.ts`, shared by the populated and the empty
 * module so both describe the same import rule.
 */
const PAGES_MODULE_HEADER = `/**
 * AUTO-GENERATED FILE. DO NOT EDIT.
 *
 * This module is produced by scripts/generate-frontend-plugin-registry.mjs
 * and lists every plugin's page declarations: paths, search-engine fields, and
 * server fetchers, without components. The server-side plugin page registry
 * reads it while rendering the catch-all routes.
 *
 * Each plugin is imported from its src/frontend/pages.ts (or the compiled file
 * its exports."./frontend/pages" names), never from frontend.ts. Next.js adds
 * every client component reachable from a server component's imports to that
 * route's first download, so a server registry that imported frontend.ts would
 * send every plugin's page components to every visitor.
 *
 * A plugin that ships no pages entry yet is imported from its frontend entry
 * instead, marked below, and keeps that cost until it adds one.
 */
import type { IPluginPages } from '@/types';

`;

/**
 * Renders the TypeScript source for the page declarations module the server
 * registry imports.
 *
 * Each plugin's pages entry is imported under a namespace binding and its
 * `IPluginPages` value is found at load time with `Object.values().find()`,
 * the same contract `plugins.generated.ts` uses, so a plugin may name the
 * export anything. A plugin with no pages entry falls back to its frontend
 * entry, whose `IPlugin` value has the same `manifest`, `pages`, and
 * `adminPages` fields, so its pages keep rendering while it migrates. The
 * fallback is marked in the generated file and announced by `run()`.
 *
 * @param {Array<object>} metadata - Plugin metadata from `collectPluginMetadata`.
 * @returns {string} The module source.
 */
function renderPagesModule(metadata) {
    if (metadata.length === 0) {
        return `${PAGES_MODULE_HEADER}export const pluginPages: IPluginPages[] = [];
export const failedPluginPageLoads: ReadonlyArray<{ readonly pluginId: string; readonly reason: string }> = [];
`;
    }

    const imports = metadata
        .map(({ id, importPath, pagesImportPath }) => {
            const safeId = id.replace(/[^a-zA-Z0-9_]/g, '_');
            const specifier = toCodeStringLiteral(pagesImportPath ?? importPath);
            const note = pagesImportPath ? '' : ' // No pages entry yet: imports the whole frontend entry.';
            return `import * as ${safeId}_pages from ${specifier};${note}`;
        })
        .join('\n');

    const candidates = metadata
        .map(({ id }) => {
            const safeId = id.replace(/[^a-zA-Z0-9_]/g, '_');
            return `    { pluginId: ${toCodeStringLiteral(id)}, module: ${safeId}_pages as Record<string, unknown> },`;
        })
        .join('\n');

    return `${PAGES_MODULE_HEADER}${imports}

interface IPagesCandidate {
    pluginId: string;
    module: Record<string, unknown>;
}

interface IPagesLoadFailure {
    pluginId: string;
    reason: string;
}

/**
 * Returns true when value has the minimum IPluginPages shape: a manifest with
 * a non-empty string id and title, and page lists that are arrays when present.
 */
function isPluginPagesShape(value: unknown): value is IPluginPages {
    if (typeof value !== 'object' || value === null) return false;
    const v = value as Record<string, unknown>;
    if (typeof v.manifest !== 'object' || v.manifest === null) return false;
    const m = v.manifest as Record<string, unknown>;
    const listsValid = (v.pages === undefined || Array.isArray(v.pages))
        && (v.adminPages === undefined || Array.isArray(v.adminPages));
    return typeof m.id === 'string' && m.id.length > 0
        && typeof m.title === 'string' && m.title.length > 0
        && listsValid;
}

/**
 * Finds a plugin module's IPluginPages value. Records a failure and returns
 * null when there is none, so one malformed plugin drops only its own pages
 * instead of throwing during module load and taking every plugin page down.
 */
function loadPagesCandidate(candidate: IPagesCandidate, failures: IPagesLoadFailure[]): IPluginPages | null {
    const found = Object.values(candidate.module).find(isPluginPagesShape) ?? null;
    if (!found) {
        const reason = 'No IPluginPages-shaped export found. Ensure src/frontend/pages.ts exports a constant typed IPluginPages: { manifest, pages, adminPages }.';
        failures.push({ pluginId: candidate.pluginId, reason });
        console.error(\`[pluginPages.generated] Failed to load the pages of plugin '\${candidate.pluginId}': \${reason}\`);
    }
    return found;
}

const _candidates: IPagesCandidate[] = [
${candidates}
];

const _failures: IPagesLoadFailure[] = [];

/**
 * Every plugin's page declarations whose module produced a valid shape.
 */
export const pluginPages: IPluginPages[] = _candidates
    .map(c => loadPagesCandidate(c, _failures))
    .filter((p): p is IPluginPages => p !== null);

/**
 * Plugins whose pages module failed validation at load time, for diagnostics.
 */
export const failedPluginPageLoads: ReadonlyArray<IPagesLoadFailure> = _failures;
`;
}

/**
 * Writes a .d.ts sidecar next to each compiled plugin artifact.
 *
 * The root tsconfig uses `moduleResolution: "Node"` (legacy), so it doesn't
 * honor package `exports.types` conditions and instead looks for `.d.ts` files
 * sitting next to the imported `.js`. Each compiled plugin frontend therefore
 * needs a declaration that lets the registry's namespace import resolve.
 *
 * The declaration is intentionally permissive: it advertises a single
 * `plugin: IPlugin` and a matching default export so namespace imports always
 * compile, but the runtime registry rediscovers the actual export via
 * Object.values().find() regardless of name. Plugin authors are not bound to
 * use this exact identifier — the sidecar exists only to satisfy TS module
 * resolution, not to constrain the plugin's public API.
 *
 * The plugin's own build intentionally does not emit .d.ts — core's registry
 * generator owns the declarations because that's the only consumer that needs
 * them. The sidecar is reproducible from plugin source, so the plugin's
 * `dist/` stays a build artifact. We write using the `@delphian/tronrelic-types`
 * specifier (aliased project-wide in tsconfig.paths) so the sidecar resolves
 * without needing the plugin's node_modules to contain the types package.
 */
async function writeCompiledPluginTypes(metadata) {
    for (const entry of metadata) {
        if (!entry.isCompiled) {
            continue;
        }
        const sidecarPath = entry.absoluteEntry.replace(/\.(js|mjs|cjs)$/, '.d.ts');
        const contents = `/**\n * AUTO-GENERATED FILE. DO NOT EDIT.\n *\n * This declaration file is produced by\n * scripts/generate-frontend-plugin-registry.mjs so the core registry's\n * namespace import resolves under moduleResolution: "Node" without allowJs.\n *\n * The shape below is a TS-resolution affordance, not a runtime contract:\n * the registry discovers the IPlugin via Object.values().find() at load time,\n * so plugin authors may use any named export — this file does not bind them\n * to the identifier 'plugin' nor to providing a default export.\n */\nimport type { IPlugin } from '@delphian/tronrelic-types';\n\ndeclare const plugin: IPlugin;\nexport { plugin };\nexport default plugin;\n`;
        await writeIfChanged(sidecarPath, contents);
    }
}

/**
 * Writes a .d.ts sidecar next to each compiled pages entry.
 *
 * Mirrors `writeCompiledPluginTypes`: the root tsconfig resolves a bare `.js`
 * import only through a sibling `.d.ts`, and plugin builds emit none, so the
 * page declarations module needs one to compile. The declared name does not
 * bind the plugin, because the registry finds the export by its shape.
 *
 * @param {Array<object>} metadata - Plugin metadata from `collectPluginMetadata`.
 */
async function writeCompiledPagesTypes(metadata) {
    for (const entry of metadata) {
        if (!entry.pagesIsCompiled) {
            continue;
        }
        const sidecarPath = entry.pagesAbsoluteEntry.replace(/\.(js|mjs|cjs)$/, '.d.ts');
        const contents = `/**
 * AUTO-GENERATED FILE. DO NOT EDIT.
 *
 * This declaration file is produced by
 * scripts/generate-frontend-plugin-registry.mjs so the core registry's
 * namespace import of this compiled pages entry resolves under
 * moduleResolution: "Node" without allowJs. The registry finds the export by
 * its shape, so the name below does not bind the plugin.
 */
import type { IPluginPages } from '@delphian/tronrelic-types';

declare const pages: IPluginPages;
export { pages };
export default pages;
`;
        await writeIfChanged(sidecarPath, contents);
    }
}

/**
 * Writes the registry file when its contents change.
 *
 * It compares the newly generated code with the existing file to avoid unnecessary rewrites. This minimizes spurious rebuilds during development.
 */
async function writeIfChanged(filePath, contents) {
    try {
        const existing = await fs.readFile(filePath, 'utf8');
        if (existing === contents) {
            return;
        }
    } catch {
        await fs.mkdir(dirname(filePath), { recursive: true });
    }

    await fs.writeFile(filePath, contents, 'utf8');
}

/**
 * Discovers plugin directories that ship widget components.
 *
 * Accepts either a legacy raw TS registry at `src/frontend/widgets/index.ts`
 * or a `package.json` exposing `exports."./frontend/widgets"` for self-built
 * plugins. The exports field is checked first so an opted-in plugin wins even
 * when the raw TS file is still present in the source tree.
 */
async function discoverWidgetDirectories() {
    const directories = [];
    const entries = await fs.readdir(pluginsRoot, { withFileTypes: true });

    for (const entry of entries) {
        if (!entry.isDirectory()) {
            continue;
        }

        const directory = join(pluginsRoot, entry.name);

        try {
            await fs.access(directory);
        } catch {
            continue;
        }

        const resolved = await resolveWidgetsEntry(directory);
        if (resolved) {
            directories.push(directory);
            continue;
        }

        try {
            await fs.access(join(directory, 'src', 'frontend', 'widgets', 'index.ts'));
            directories.push(directory);
        } catch {
            // Plugin doesn't have widget components
        }
    }

    return directories;
}

/**
 * Collects widget component metadata for loader generation.
 *
 * Each plugin with widgets gets one dynamic-import loader in
 * `widgets.generated.ts`, keyed by the plugin id read from its manifest.
 */
async function collectWidgetMetadata() {
    const directories = await discoverWidgetDirectories();
    const metadata = [];

    for (const directory of directories) {
        const packageJsonPath = join(directory, 'package.json');
        const manifestPath = join(directory, 'src', 'manifest.ts');
        const packageJson = await readJson(packageJsonPath);
        const resolvedEntry = await resolveWidgetsEntry(directory, packageJson);
        const widgetsEntry = resolvedEntry || join(directory, 'src', 'frontend', 'widgets', 'index.ts');
        const fallbackId = packageJson.name?.split('/').at(-1) || directory.split(/[\\/]/).at(-1);
        const pluginId = await readPluginId(manifestPath, fallbackId);
        const isCompiled = /\.(js|mjs|cjs)$/.test(widgetsEntry);

        metadata.push({
            id: pluginId,
            importPath: toImportSpecifier(widgetsOutputDir, widgetsEntry),
            absoluteEntry: widgetsEntry,
            isCompiled
        });
    }

    return metadata;
}

/**
 * Writes a .d.ts sidecar next to each compiled widget artifact.
 *
 * Mirrors `writeCompiledPluginTypes`: the root tsconfig uses
 * `moduleResolution: "Node"` (legacy) without `allowJs`, so importing a `.js`
 * widget registry without a sibling `.d.ts` triggers TS2307. Each compiled
 * widget entry needs a declaration stating that it exports
 * `widgetComponents: Record<string, WidgetComponent>` — the exact shape
 * `widgets.generated.ts` imports.
 *
 * The plugin's own build intentionally does not emit .d.ts — core's registry
 * generator owns the declarations because that's the only consumer that needs
 * them. The sidecar is reproducible from plugin source, so the plugin's
 * `dist/` stays a build artifact.
 */
async function writeCompiledWidgetTypes(metadata) {
    for (const entry of metadata) {
        if (!entry.isCompiled) {
            continue;
        }
        const sidecarPath = entry.absoluteEntry.replace(/\.(js|mjs|cjs)$/, '.d.ts');
        const contents = `/**\n * AUTO-GENERATED FILE. DO NOT EDIT.\n *\n * This declaration file is produced by\n * scripts/generate-frontend-plugin-registry.mjs and gives core's\n * widgets.generated.ts a typed named import for this compiled widget\n * registry. The plugin's own build intentionally skips .d.ts emission —\n * core owns this sidecar because core is the only consumer.\n */\nimport type { WidgetComponent } from '@delphian/tronrelic-types';\n\nexport declare const widgetComponents: Record<string, WidgetComponent>;\n`;
        await writeIfChanged(sidecarPath, contents);
    }
}

/**
 * Escapes for the characters `JSON.stringify` leaves as themselves although
 * generated code should not carry them literally: `<`, `>`, and `/`, which
 * close a tag or a script element wherever the output is embedded in markup,
 * and the two Unicode line separators, which older parsers read as a line
 * break inside a string. The two separators are built with
 * `String.fromCharCode` so this file never holds one literally: a raw line
 * separator inside a regular expression literal ends it early.
 */
const LINE_SEPARATOR = String.fromCharCode(0x2028);
const PARAGRAPH_SEPARATOR = String.fromCharCode(0x2029);
const UNSAFE_CODE_CHAR_ESCAPES = {
    '<': '\\u003C',
    '>': '\\u003E',
    '/': '\\u002F',
    [LINE_SEPARATOR]: '\\u2028',
    [PARAGRAPH_SEPARATOR]: '\\u2029'
};

/** Matches every character in the escape table above. */
const UNSAFE_CODE_CHARS = new RegExp(`[<>/${LINE_SEPARATOR}${PARAGRAPH_SEPARATOR}]`, 'g');

/**
 * Renders a value as a string literal that is safe to concatenate into
 * generated source.
 *
 * `JSON.stringify` escapes the quote and the backslash that could close the
 * literal, but passes the characters above through unchanged, which is why a
 * code scanner treats it on its own as an incomplete sanitizer for code
 * construction. Writing them as `\uXXXX` escapes leaves the string a parser
 * reads out of the literal unchanged, so an escaped import specifier names the
 * same module and Next records it in the loadable manifest under the same path.
 *
 * @param value - A plugin id or import path to embed in the generated module.
 *   Both come from a plugin's manifest text or directory layout rather than
 *   from this repository.
 * @returns The quoted, escaped literal.
 */
function toCodeStringLiteral(value) {
    return JSON.stringify(value).replace(UNSAFE_CODE_CHARS, (char) => UNSAFE_CODE_CHAR_ESCAPES[char]);
}

/**
 * Header shared by the populated and the empty widget registry, so the two
 * shapes describe themselves the same way.
 */
const WIDGETS_MODULE_HEADER = `/**
 * AUTO-GENERATED FILE. DO NOT EDIT.
 *
 * This module is produced by scripts/generate-frontend-plugin-registry.mjs
 * and maps each plugin id to a component that renders that plugin's widgets.
 *
 * Each entry is a \`next/dynamic\` component around an \`import()\`, so webpack
 * puts every plugin's widgets in a chunk of their own and a page loads only
 * the plugins whose widgets it shows. The site layout reaches this file on
 * every page, so a static import here would put every plugin's widgets into
 * every page's first scripts. \`next/dynamic\` rather than \`React.lazy\` makes
 * the server send the \`<link>\` for each chunk's stylesheet, so a widget
 * renders on the server and paints styled from the first byte.
 */
`;

/**
 * Renders the TypeScript source for the widget registry module.
 *
 * Generates one `next/dynamic` component per plugin, keyed by the plugin id.
 * The id is the one each widget's data carries as `pluginId`, so the renderer
 * can pick the component without knowing the plugin's widget ids in advance;
 * the component takes the widget id as a prop. Each plugin exports a
 * widgetComponents record mapping widget IDs to React components;
 * `readWidgetMap` checks its shape when the chunk arrives.
 *
 * Each entry keeps the literal `import()` inside its `dynamic()` call,
 * because that is where Next.js's compiler finds the chunk whose stylesheet
 * the server must link.
 */
function renderWidgetsModule(metadata) {
    if (metadata.length === 0) {
        return `${WIDGETS_MODULE_HEADER}import type { ComponentType } from 'react';
import type { IPluginWidgetProps } from './createPluginWidgetPicker';

/**
 * Plugin widget components keyed by plugin id. Empty because no plugins
 * export widget components.
 */
export const pluginWidgetComponents: Record<string, ComponentType<IPluginWidgetProps>> = {};
`;
    }

    // Each entry reads the module's widgetComponents through readWidgetMap
    // rather than destructuring it, so a plugin that fails to export the map
    // costs only its own widgets instead of throwing inside every zone.
    const entries = metadata
        .map(({ id, importPath }) => {
            const key = toCodeStringLiteral(id);
            // Emit the specifier as an escaped string literal, so a path
            // holding a quote, a backslash, or a character a parser could read
            // as code cannot inject anything into the generated module. The
            // escapes leave the string the compiler reads out of the literal
            // unchanged, so Next still finds the chunk whose stylesheet the
            // server links and keys it under the same module path.
            const specifier = toCodeStringLiteral(importPath);
            return [
                `    ${key}: dynamic(() =>`,
                `        import(${specifier}).then((mod) => createPluginWidgetPicker(readWidgetMap(${key}, mod)))`,
                `            .catch(handlePluginLoadFailure(${key}))),`
            ].join('\n');
        })
        .join('\n');

    const registry = `import type { ComponentType } from 'react';
import dynamic from 'next/dynamic';
import type { WidgetComponent } from '@/types';
import { createPluginWidgetPicker, type IPluginWidgetProps } from './createPluginWidgetPicker';

/**
 * Validates a plugin's widget map when its chunk arrives.
 *
 * Returns an empty map, with a logged error, for a missing or non-object
 * export. A plugin whose frontend bundle lacks widgetComponents then renders
 * none of its widgets instead of throwing inside every zone that shows one.
 */
function readWidgetMap(pluginId: string, mod: unknown): Record<string, WidgetComponent> {
    const widgets = (mod as { widgetComponents?: unknown }).widgetComponents;
    let result: Record<string, WidgetComponent> = {};
    if (widgets == null) {
        console.error(
            \`[widgets.generated] Plugin '\${pluginId}' module did not export widgetComponents. \` +
            \`Ensure src/frontend/widgets/index.ts contains \\\`export const widgetComponents = {...}\\\`.\`
        );
    } else if (typeof widgets !== 'object') {
        console.error(
            \`[widgets.generated] Plugin '\${pluginId}' widgetComponents export is not an object (got \${typeof widgets}).\`
        );
    } else {
        result = widgets as Record<string, WidgetComponent>;
    }
    return result;
}

/**
 * Builds the \`.catch\` handler for one plugin's widget chunk.
 *
 * A chunk can disappear between deploys, so a browser holding an older page
 * can ask for a file the server no longer has. The handler logs the failure
 * and resolves to a picker over an empty map, so the plugin's widgets render
 * the missing-widget stand-in instead of taking the page section down.
 */
function handlePluginLoadFailure(pluginId: string): (error: unknown) => ComponentType<IPluginWidgetProps> {
    /** Log the failed import and hand \`next/dynamic\` a picker with no widgets. */
    function onLoadFailure(error: unknown): ComponentType<IPluginWidgetProps> {
        console.error(\`[widgets.generated] Failed to load the widgets of plugin '\${pluginId}'.\`, error);
        return createPluginWidgetPicker({});
    }
    return onLoadFailure;
}

/**
 * Plugin widget components keyed by plugin id. Each renders the widget its
 * \`widgetId\` prop names; widget ids inside each plugin's map must match the
 * ids used in backend widget registration.
 */
export const pluginWidgetComponents: Record<string, ComponentType<IPluginWidgetProps>> = {
${entries}
};
`;

    return `${WIDGETS_MODULE_HEADER}${registry}`;
}

/**
 * Recursively counts files inside a directory.
 *
 * Used purely for the asset-copy log line so operators can see at a glance
 * how many plugin-owned files were staged into the frontend public folder.
 */
async function countFilesRecursive(directory) {
    let count = 0;
    const entries = await fs.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
        if (entry.isDirectory()) {
            count += await countFilesRecursive(join(directory, entry.name));
        } else {
            count++;
        }
    }
    return count;
}

/**
 * Copies plugin-owned static assets into the frontend public folder.
 *
 * Why this exists: plugins need stable, unfingerprinted public URLs for assets
 * that external consumers cache long-term — Open Graph images, manifest icons,
 * favicons. Webpack-imported assets (the `src/frontend/assets/` convention)
 * get hashed URLs that change every build, which breaks social media previews
 * cached by Facebook, Twitter, Discord, and Slack for weeks at a time.
 *
 * Convention: each plugin may declare a `src/frontend/public/` directory.
 * Everything inside is mirrored to `src/frontend/public/plugins/<plugin-id>/`
 * before `next build` runs, so Next.js's static file server picks them up
 * automatically. Plugin authors reference the deployed path as
 * `/plugins/<plugin-id>/<file>` from page configs, components, or metadata.
 *
 * The destination directory is wiped before each run so removed or renamed
 * plugins don't leave orphan files behind. The destination is git-ignored
 * (see .gitignore) because it is a build artifact reproducible from sources.
 */
async function copyPluginPublicAssets() {
    // Wipe stale assets from previous runs (handles removed/renamed plugins)
    // and recreate the parent so the destination is always present for inspection
    // even when no plugins ship public/ directories.
    await fs.rm(publicAssetsOutputRoot, { recursive: true, force: true });
    await fs.mkdir(publicAssetsOutputRoot, { recursive: true });

    const entries = await fs.readdir(pluginsRoot, { withFileTypes: true });
    let pluginsWithAssets = 0;
    let totalFilesCopied = 0;

    for (const entry of entries) {
        if (!entry.isDirectory()) {
            continue;
        }

        const pluginDirectory = join(pluginsRoot, entry.name);
        const sourcePublicDir = join(pluginDirectory, 'src', 'frontend', 'public');
        const manifestPath = join(pluginDirectory, 'src', 'manifest.ts');
        const packageJsonPath = join(pluginDirectory, 'package.json');

        // Skip plugins that don't ship a public/ directory. Use lstat (not stat)
        // so a symlinked public/ dir is rejected outright instead of being followed
        // — see the symlink filter on fs.cp below for the same defense in depth.
        try {
            const stat = await fs.lstat(sourcePublicDir);
            if (!stat.isDirectory()) {
                if (stat.isSymbolicLink()) {
                    console.warn(`⚠️  Skipping public assets for ${entry.name}: src/frontend/public is a symlink (refused)`);
                }
                continue;
            }
        } catch {
            continue;
        }

        // Resolve plugin id from manifest (matches the import-registry convention)
        let pluginId;
        try {
            const packageJson = await readJson(packageJsonPath);
            pluginId = await readPluginId(manifestPath, packageJson.name.split('/').at(-1));
        } catch (error) {
            console.warn(`⚠️  Skipping public assets for ${entry.name}: failed to resolve plugin id (${error.message})`);
            continue;
        }

        // Validate pluginId before using it as a filesystem path segment.
        // readPluginId() returns whatever string sits between quotes in manifest.ts,
        // which would let an id like '../foo' or 'a/b' write outside the destination
        // root or produce broken public URLs. Restrict to the same character set
        // every other TronRelic plugin id uses in practice.
        if (!pluginId || !/^[a-zA-Z0-9_-]+$/.test(pluginId)) {
            console.warn(`⚠️  Skipping public assets for ${entry.name}: invalid plugin id "${pluginId}" (must match [a-zA-Z0-9_-]+)`);
            continue;
        }

        const destinationDir = join(publicAssetsOutputRoot, pluginId);

        // Refuse to follow symlinks anywhere inside the plugin's public/ tree.
        // Plugins are first-party code, but a stray symlink pointing at host files
        // would silently mirror them into the publicly-served Next.js folder. The
        // filter walks every entry, lstat's it, and rejects symlinks before copy.
        await fs.cp(sourcePublicDir, destinationDir, {
            recursive: true,
            filter: async (src) => {
                const stat = await fs.lstat(src);
                if (stat.isSymbolicLink()) {
                    console.warn(`⚠️  Skipping symlink in ${entry.name} public assets: ${relative(pluginDirectory, src)}`);
                    return false;
                }
                return true;
            }
        });

        const fileCount = await countFilesRecursive(destinationDir);
        pluginsWithAssets++;
        totalFilesCopied += fileCount;
    }

    if (pluginsWithAssets > 0) {
        console.log(`✅ Copied ${totalFilesCopied} public asset(s) from ${pluginsWithAssets} plugin(s) → src/frontend/public/plugins/`);
    } else {
        console.log(`✅ No plugin public assets to copy`);
    }
}

/**
 * Orchestrates registry generation.
 *
 * Generates the plugin registry (static imports of each plugin's frontend
 * entry), the page declarations registry the server reads (static imports of
 * each plugin's pages entry), and the widget loader registry (one dynamic
 * import per plugin), then mirrors each plugin's `src/frontend/public/`
 * directory into the frontend's public folder so Next.js can serve
 * plugin-owned static assets at stable URLs.
 *
 * Each plugin still lacking a pages entry is named in a warning, because its
 * page components reach every visitor until it adds one.
 */
async function run() {
    // Generate plugin loaders (lazy imports)
    const pluginMetadata = await collectPluginMetadata();
    const pluginModuleSource = renderModule(pluginMetadata);
    await writeIfChanged(outputPath, pluginModuleSource);

    // Emit a typed .d.ts sidecar next to each compiled plugin artifact so the
    // root tsconfig (moduleResolution: Node, legacy) can type default imports
    // without each plugin shipping its own declarations.
    await writeCompiledPluginTypes(pluginMetadata);

    // Generate the page declarations registry the server-side page registry
    // imports, plus sidecars for its compiled entries.
    await writeIfChanged(pagesOutputPath, renderPagesModule(pluginMetadata));
    await writeCompiledPagesTypes(pluginMetadata);
    for (const { directoryName, pagesImportPath } of pluginMetadata) {
        if (!pagesImportPath) {
            console.warn(
                `⚠️  ${directoryName} has no src/frontend/pages.ts (or exports."./frontend/pages"), so the ` +
                `server registry imports its frontend entry and every one of its page components ships in ` +
                `the catch-all route's first download. Export its page declarations as an IPluginPages ` +
                `constant from src/frontend/pages.ts, using an empty list if it has none.`
            );
        }
    }

    // Generate widget loader registry (one dynamic import per plugin)
    const widgetMetadata = await collectWidgetMetadata();
    const widgetModuleSource = renderWidgetsModule(widgetMetadata);
    await writeIfChanged(widgetsOutputPath, widgetModuleSource);

    // Emit a typed .d.ts sidecar next to each compiled widget artifact for the
    // same reason as plugin frontends — the root tsconfig cannot resolve bare
    // .js imports without allowJs under strict mode.
    await writeCompiledWidgetTypes(widgetMetadata);

    // Mirror plugin-owned static assets into the frontend public folder
    await copyPluginPublicAssets();

    console.log(`✅ Generated plugin registry: ${pluginMetadata.length} plugins`);
    console.log(`✅ Generated page declarations registry: ${pluginMetadata.filter(p => p.pagesImportPath).length} of ${pluginMetadata.length} plugins ship a pages entry`);
    console.log(`✅ Generated widget registry: ${widgetMetadata.length} plugins with widgets`);
}

void run();
