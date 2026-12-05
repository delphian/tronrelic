'use client';

import { useMemo } from 'react';
import { pluginRegistry } from '../lib/pluginRegistry';
import { createPluginContext } from '../lib/frontendPluginContext';

interface PluginPageHandlerProps {
    /** The plugin the catch-all route resolved this request to. */
    pluginId: string;

    /**
     * The page's path as the plugin registered it, wildcard included (for
     * example '/blog/*'), so the browser renders the page the server chose
     * instead of matching the request path a second time.
     */
    pagePath: string;

    initialData?: unknown;
}

/**
 * Finds the component for the page the server already resolved, and logs the
 * likely cause when the plugin attaches none.
 *
 * The catch-all route decides which page serves a request from the plugin's
 * component-free `pages.ts`, while the component comes from its `frontend.ts`.
 * A page declared in the first and missing from the second therefore answers
 * 200 with an empty body, and this log is the only sign of why. The lookup is
 * by plugin and registered path rather than by request path, because
 * re-matching the request path would make that case render a neighbouring
 * page: a declared '/blog/archive' with no component falls through to the
 * '/blog/*' component, which then receives the archive's `initialData`.
 *
 * @param pluginId - The plugin the catch-all route resolved the request to.
 * @param pagePath - The page's registered path, wildcard included.
 * @returns The page with its component, or undefined when none is attached.
 */
function findPluginPage(pluginId: string, pagePath: string) {
    const page = pluginRegistry.getPageByPluginAndPath(pluginId, pagePath);
    if (!page) {
        console.error(
            `[PluginPageHandler] Plugin '${pluginId}' attaches no component to '${pagePath}'. ` +
            `A page declared in its src/frontend/pages.ts must appear in its frontend.ts with a component.`
        );
    }
    return page;
}

/**
 * Plugin page handler component.
 *
 * Looks up a plugin page synchronously from the eagerly-bootstrapped plugin
 * registry and renders it with plugin-specific context. The registry is
 * populated at module load by `pluginRegistry.bootstrap()` (called from
 * pluginRegistry.ts as a top-level side effect of importing
 * plugins.generated.ts), so the lookup always resolves immediately on both the
 * SSR pass and the client hydration pass — no useEffect, no polling, no
 * loading flash.
 *
 * Receives optional `initialData` from the catch-all route's serverDataFetcher
 * pipeline and forwards it to the plugin component as a prop, enabling true
 * server-side rendering of plugin page bodies.
 *
 * Returns null when the resolved page has no component. The catch-all route
 * already 404s paths no enabled plugin declares, so this happens only when a
 * plugin's page declarations and its components disagree; `findPluginPage`
 * logs it.
 */
export function PluginPageHandler({ pluginId, pagePath, initialData }: PluginPageHandlerProps) {
    const pageConfig = useMemo(() => findPluginPage(pluginId, pagePath), [pluginId, pagePath]);
    const context = useMemo(() => {
        if (!pageConfig) {
            return null;
        }
        return createPluginContext(pluginId);
    }, [pageConfig, pluginId]);

    if (!pageConfig || !context) {
        return null;
    }

    const PageComponent = pageConfig.component;
    return <PageComponent context={context} initialData={initialData} />;
}
