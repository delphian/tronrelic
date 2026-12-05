/**
 * Resets generated plugin/widget registry files to empty stubs.
 *
 * Why this exists: the frontend and backend import from four registry files
 * that are produced by generate-{backend,frontend}-plugin-registry.mjs at
 * build time. When plugins are present in src/plugins/, those generators emit
 * static imports into plugin source trees. That breaks `tsc --noEmit` because
 * (a) each plugin's nested node_modules/@delphian/tronrelic-types creates
 * duplicate type identities and (b) transitive import chains pull the entire
 * plugin graph into the core typecheck.
 *
 * This script writes the same empty output each generator emits when no
 * plugins are discovered, so typecheck can run against core code only. The
 * real generators run again during `build:frontend` (via generate:plugins)
 * before `next build`, so production builds are unaffected.
 */

import { promises as fs } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const repoRoot = join(__dirname, '..');

const backendPluginStub = `/**
 * AUTO-GENERATED FILE. DO NOT EDIT.
 *
 * This module is produced by scripts/generate-backend-plugin-registry.mjs
 * and provides static imports for all discovered backend plugins.
 *
 * Regenerate by running: node scripts/generate-backend-plugin-registry.mjs
 */

import type { IPlugin, IPluginManifest } from '@/types';

/**
 * No plugins discovered.
 */
export async function loadDiscoveredPlugins(): Promise<IPlugin[]> {
    return [];
}
`;

const frontendPluginStub = `/**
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

export const frontendPlugins: IPlugin[] = [];
export const failedPluginLoads: ReadonlyArray<{ readonly pluginId: string; readonly reason: string }> = [];
`;

const frontendPluginPagesStub = `/**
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

export const pluginPages: IPluginPages[] = [];
export const failedPluginPageLoads: ReadonlyArray<{ readonly pluginId: string; readonly reason: string }> = [];
`;

const widgetStub = `/**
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
import type { ComponentType } from 'react';
import type { IPluginWidgetProps } from './createPluginWidgetPicker';

/**
 * Plugin widget components keyed by plugin id. Empty because no plugins
 * export widget components.
 */
export const pluginWidgetComponents: Record<string, ComponentType<IPluginWidgetProps>> = {};
`;

const targets = [
    { path: join(repoRoot, 'src', 'backend', 'loaders', 'plugins.generated.ts'), content: backendPluginStub },
    { path: join(repoRoot, 'src', 'frontend', 'components', 'plugins', 'plugins.generated.ts'), content: frontendPluginStub },
    { path: join(repoRoot, 'src', 'frontend', 'components', 'plugins', 'pluginPages.generated.ts'), content: frontendPluginPagesStub },
    { path: join(repoRoot, 'src', 'frontend', 'components', 'widgets', 'widgets.generated.ts'), content: widgetStub }
];

/**
 * Writes each stub, creating parent directories if needed.
 */
async function run() {
    for (const { path, content } of targets) {
        await fs.mkdir(dirname(path), { recursive: true });
        await fs.writeFile(path, content, 'utf8');
    }
    console.log(`✅ Reset ${targets.length} generated registry file(s) to empty stubs`);
}

void run();
