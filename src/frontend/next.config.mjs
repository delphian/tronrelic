import 'dotenv/config';
import { readdirSync, readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const repoRoot = join(__dirname, '..', '..');
const pluginsRoot = join(repoRoot, 'src', 'plugins');

/**
 * Discovers plugin package names for Next.js transpilation.
 *
 * Returns only plugins that still ship raw TS/TSX for their frontend. Plugins
 * whose `exports."./frontend"` points at a compiled artifact (.js/.mjs) are
 * omitted so Next doesn't re-transpile them — their build tooling already
 * produced the bundle core will import. New plugins migrate one at a time by
 * adding a compiled frontend export.
 */
function discoverPluginPackages() {
    try {
        const entries = readdirSync(pluginsRoot, { withFileTypes: true });
        return entries
            .filter(entry => entry.isDirectory())
            .flatMap(entry => {
                if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === 'dist') {
                    return [];
                }

                const packageJsonPath = join(pluginsRoot, entry.name, 'package.json');

                try {
                    const manifest = JSON.parse(readFileSync(packageJsonPath, 'utf8'));
                    if (!manifest.name) {
                        return [];
                    }
                    if (hasCompiledFrontendExport(manifest)) {
                        return [];
                    }
                    return [manifest.name];
                } catch {
                    return [];
                }
            });
    } catch (error) {
        console.warn('Failed to read plugin packages for Next.js transpilation.', error);
        return [];
    }
}

/**
 * Returns true when the plugin's frontend export resolves to a compiled file.
 *
 * Checking the extension (not just presence of exports) lets legacy plugins
 * keep their existing `exports."./frontend"` pointing at `src/frontend/frontend.ts`
 * without accidentally opting them out of transpilePackages.
 */
function hasCompiledFrontendExport(manifest) {
    const exportsField = manifest.exports;
    if (!exportsField || typeof exportsField !== 'object') {
        return false;
    }
    const frontend = exportsField['./frontend'];
    if (!frontend) {
        return false;
    }
    const resolved = typeof frontend === 'string'
        ? frontend
        : (frontend.import || frontend.default || frontend.require || null);
    if (!resolved) {
        return false;
    }
    return /\.(js|mjs|cjs)$/.test(resolved);
}

const pluginPackages = discoverPluginPackages();

/**
 * Resolves the backend origin for server-side rewrites.
 *
 * Requires SITE_BACKEND environment variable:
 * - Docker: http://backend:4000 for container-to-container communication
 * - Local npm: http://localhost:4000 for local development
 *
 * The rewrite rule converts client-side /api/* requests into backend API calls:
 * - Browser requests /api/markets → Next.js rewrites to configured SITE_BACKEND/api/markets
 *
 * @returns {string} Backend origin without a trailing slash
 */
function resolveInternalApiOrigin() {
    if (!process.env.SITE_BACKEND) {
        throw new Error('SITE_BACKEND environment variable is required for API rewrites');
    }
    return process.env.SITE_BACKEND.replace(/\/$/, '');
}

/**
 * Content-Security-Policy directives sent on every page.
 *
 * These close the attacks that need no script allowance to stop: `object-src
 * 'none'` blocks plugin content such as Flash or Java applets, `base-uri 'self'`
 * stops injected markup from adding a `<base>` tag that silently points every
 * relative URL at another host, and `frame-ancestors 'self'` is the modern form
 * of the `X-Frame-Options: SAMEORIGIN` header nginx already sends. The site uses
 * none of the blocked features.
 *
 * The script policy is not here. It needs a fresh nonce on every request, so
 * the middleware builds it (`lib/buildContentSecurityPolicy.ts`) and sends it as
 * an enforcing header of its own on every page it runs for. That policy repeats
 * the directives below, so a page is covered whichever header the browser
 * receives; this one still covers the paths the middleware skips. `form-action` is left
 * out of both: the OAuth consent form redirects to the connecting app's
 * callback address, which Chrome checks against `form-action`.
 */
const BASE_CSP_DIRECTIVES = [
    "object-src 'none'",
    "base-uri 'self'"
];

/** @type {import('next').NextConfig} */
const nextConfig = {
    output: 'standalone',
    // Drop the `X-Powered-By: Next.js` response header. It tells scanners which
    // framework to target and gives visitors nothing.
    poweredByHeader: false,
    // `charset: false` is load-bearing rather than cosmetic. When a compiled
    // stylesheet contains any non-ASCII character — a `content: '·'` separator,
    // a `\2212` written literally — Dart Sass marks the encoding for the reader:
    // `@charset "UTF-8";` in expanded output, and a UTF-8 byte-order mark in
    // compressed output, which is what production builds use.
    //
    // That mark is correct for a file served on its own and wrong here, because
    // Next concatenates every CSS module into one chunk. The BOM then lands in
    // the middle of the chunk, where nothing strips it, and CSS treats U+FEFF as
    // an ordinary identifier character: the module's first rule parses as a type
    // selector named U+FEFF combined with that rule's class, matches no element,
    // and is dropped in silence. Three modules were losing their first
    // rule this way in production — the universe plugin's `.stage_card`, which
    // left the full-screen stage with a card's padding around the canvas,
    // `.seo_section` in PluginPageWithZones, and `.section_heading` in
    // MarketOnchainSection.
    //
    // Turning the option off suppresses both the BOM and the `@charset` line.
    // Neither is needed: Next serves CSS as UTF-8 over HTTP, which is what
    // decides the encoding.
    //
    // `loadPaths` is the modern Sass API's name for the directories a bare
    // `@use 'breakpoints'` resolves against. Next's sass-loader uses the modern
    // API and ignores the legacy `includePaths`.
    sassOptions: {
        loadPaths: [join(__dirname, 'app')],
        charset: false,
    },
    compiler: {
        removeConsole: process.env.NODE_ENV === 'production'
            ? { exclude: ['error', 'warn'] }
            : false,
    },
    typescript: {
        ignoreBuildErrors: true,
    },
    transpilePackages: [...pluginPackages],
    // Builds and dev servers run with `--webpack` (see package.json). Next 16
    // defaults to Turbopack, which ignores this function, and these rules are
    // what let plugin SCSS modules and `.js` import specifiers resolve.
    webpack: (config, { isServer }) => {
        config.resolve = config.resolve || {};
        config.resolve.alias = {
            ...config.resolve.alias,
            '@tronrelic/plugins/loader$': false,
            '@tronrelic/plugins/loader-frontend$': false,
        };

        // Resolve .js extensions to .ts for TypeScript ESM imports
        // This is needed because TypeScript ESM uses .js extensions in imports
        // but webpack needs to resolve them to actual .ts files
        config.resolve.extensionAlias = {
            '.js': ['.ts', '.tsx', '.js', '.jsx'],
            '.mjs': ['.mts', '.mjs'],
        };

        if (!isServer) {
            config.watchOptions = {
                ...config.watchOptions,
                ignored: ['**/node_modules', '**/.git'],
            };
        }

        // Extend Next.js SCSS module rules to include plugin directories.
        //
        // transpilePackages handles JS/TS transpilation for plugins, but SCSS files
        // go through a separate webpack pipeline (css-loader + sass-loader) that has
        // its own include patterns scoped to the app directory. Without this fix,
        // plugin .scss files bypass sass-loader entirely and are served as raw text.
        //
        // This finds existing SCSS module rules and:
        // 1. Extends their include pattern to cover packages/plugins/
        // 2. Adds src/frontend/app/ to the Sass load paths for @use resolution
        config.module.rules.forEach(rule => {
            if (rule.oneOf) {
                rule.oneOf.forEach(oneOfRule => {
                    // Find rules that handle .module.scss files
                    const isScssModuleRule = oneOfRule.test instanceof RegExp &&
                        oneOfRule.test.test('example.module.scss');
                    if (isScssModuleRule) {
                        const originalInclude = oneOfRule.include;
                        oneOfRule.include = (resourcePath) => {
                            // Include plugin SCSS files
                            if (resourcePath.includes('/src/plugins/')) {
                                return true;
                            }
                            // Preserve original behavior for app SCSS files
                            if (typeof originalInclude === 'function') {
                                return originalInclude(resourcePath);
                            }
                            if (originalInclude instanceof RegExp) {
                                return originalInclude.test(resourcePath);
                            }
                            return true;
                        };

                        if (oneOfRule.use && Array.isArray(oneOfRule.use)) {
                            oneOfRule.use.forEach(loader => {
                                if (loader.loader && loader.loader.includes('sass-loader')) {
                                    loader.options = loader.options || {};
                                    loader.options.sassOptions = loader.options.sassOptions || {};
                                    loader.options.sassOptions.loadPaths = [
                                        ...(loader.options.sassOptions.loadPaths || []),
                                        join(__dirname, 'app')
                                    ];
                                }
                            });
                        }
                    }
                });
            }
        });

        return config;
    },
    experimental: {
        externalDir: true,
        webpackBuildWorker: true,
        // Production builds write the page's CSS into a `<style>` tag in the
        // HTML instead of linking separate stylesheet files. Next splits CSS
        // into one file per route segment and module group, and the browser
        // cannot paint until every linked file has arrived, so on a slow mobile
        // connection each extra file adds a round trip before first paint.
        // The cost is that the CSS travels inside every full HTML response and
        // is not cached as a file; client-side navigation is unaffected. The
        // site CSP already allows inline styles (`style-src 'unsafe-inline'`
        // in lib/buildContentSecurityPolicy.ts), which this depends on.
        inlineCss: true,
    },
    // The built-in image optimizer is switched off deliberately. It previously
    // ran with `remotePatterns: [{ protocol: 'https', hostname: '**' }]`, which
    // made `/_next/image` an unauthenticated, unrate-limited endpoint that would
    // fetch any https URL a caller named and decode it with sharp — an open
    // image proxy, and an anonymous route into whatever memory-safety bugs the
    // bundled libvips carries (GHSA-f88m-g3jw-g9cj). No component in this
    // codebase imports `next/image`, so the endpoint carried attack surface and
    // no product value.
    //
    // `unoptimized` is the authoritative kill switch, not merely a narrower
    // allowlist: Next checks it in `next-server` before validating parameters or
    // contacting any upstream, so the route 404s and sharp is never entered.
    // Restoring optimization means re-enabling this AND naming the specific
    // hostnames images are served from — never the `**` wildcard.
    images: {
        unoptimized: true,
    },
    async rewrites() {
        return [
            {
                source: '/api/:path*',
                destination: `${resolveInternalApiOrigin()}/api/:path*`,
            },
            {
                source: '/uploads/:path*',
                destination: `${resolveInternalApiOrigin()}/uploads/:path*`,
            },
            // The MCP endpoints, the Server Card, the ARD manifest (and its
            // predecessor AI Catalog path), and the OAuth
            // discovery documents live on the backend but must be reachable
            // at the site root, because MCP
            // clients derive their URLs from the public origin. Production
            // Nginx routes these straight to the backend; these rewrites cover
            // local development and any proxy that sends `/` to Next.js.
            {
                source: '/mcp',
                destination: `${resolveInternalApiOrigin()}/mcp`,
            },
            {
                source: '/mcp/public',
                destination: `${resolveInternalApiOrigin()}/mcp/public`,
            },
            {
                source: '/mcp/server-card',
                destination: `${resolveInternalApiOrigin()}/mcp/server-card`,
            },
            // The Server Card's earlier address, still served for clients and
            // crawlers that stored it.
            {
                source: '/mcp/public/server-card',
                destination: `${resolveInternalApiOrigin()}/mcp/public/server-card`,
            },
            {
                source: '/.well-known/ard.json',
                destination: `${resolveInternalApiOrigin()}/.well-known/ard.json`,
            },
            {
                source: '/.well-known/ai-catalog.json',
                destination: `${resolveInternalApiOrigin()}/.well-known/ai-catalog.json`,
            },
            {
                source: '/.well-known/oauth-protected-resource/:path*',
                destination: `${resolveInternalApiOrigin()}/.well-known/oauth-protected-resource/:path*`,
            },
            {
                source: '/.well-known/oauth-authorization-server',
                destination: `${resolveInternalApiOrigin()}/.well-known/oauth-authorization-server`,
            },
        ];
    },
    async headers() {
        return [
            // Baseline policy for every response. It must stay first: when two
            // entries set the same header, Next.js keeps the later one, which
            // is how the /oauth entry below tightens frame-ancestors.
            {
                source: '/:path*',
                headers: [
                    {
                        key: 'Content-Security-Policy',
                        value: [...BASE_CSP_DIRECTIVES, "frame-ancestors 'self'"].join('; '),
                    },
                ],
            },
            {
                source: '/images/:path*',
                headers: [
                    {
                        key: 'Cache-Control',
                        value: 'public, max-age=2592000, stale-while-revalidate=86400',
                    },
                ],
            },
            // The OAuth consent page must never render inside another site's
            // frame, or that site could overlay it and trick a user into
            // clicking Allow (clickjacking). Both headers are sent because
            // older browsers honour only X-Frame-Options. The policy repeats the
            // baseline directives because this entry replaces the one above.
            {
                source: '/oauth/:path*',
                headers: [
                    { key: 'X-Frame-Options', value: 'DENY' },
                    {
                        key: 'Content-Security-Policy',
                        value: [...BASE_CSP_DIRECTIVES, "frame-ancestors 'none'"].join('; '),
                    },
                    { key: 'Cache-Control', value: 'no-store' },
                ],
            },
            // The address page (/a/<address>) must never be indexed. The
            // robots header backs up the page's robots meta tag, and also
            // covers a response that never renders the page, such as an
            // error. The path stays out of robots.txt on purpose: a crawler
            // refused the URL there never sees noindex and can still list the
            // bare URL.
            //
            // The page streams each section in as its chain read finishes.
            // Nginx buffers proxied responses by default, which would hold the
            // whole page back until the slowest section is done;
            // X-Accel-Buffering: no turns that off for this response only.
            //
            // The second entry covers the same page under a language prefix.
            {
                source: '/a/:path*',
                headers: [
                    { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
                    { key: 'X-Accel-Buffering', value: 'no' },
                ],
            },
            {
                source: '/:lang([a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*)/a/:path*',
                headers: [
                    { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
                    { key: 'X-Accel-Buffering', value: 'no' },
                ],
            },
        ];
    },
    // Redirects moved to middleware.ts for referrer preservation
};

export default nextConfig;
