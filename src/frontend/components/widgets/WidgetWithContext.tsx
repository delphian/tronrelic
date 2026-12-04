'use client';

import { useMemo } from 'react';
import { createPluginContext } from '../../lib/frontendPluginContext';
import { MissingWidget } from './MissingWidget';
import { coreWidgetComponents } from './widgets.core';
import { pluginWidgetComponents } from './widgets.generated';

/**
 * Stable empty-config reference used as the `instanceConfig` fallback.
 *
 * Defined at module scope so the defaulted value keeps a constant
 * identity across renders. Inlining `{}` would mint a fresh object each
 * render, breaking `React.memo` and any `useEffect(..., [instanceConfig])`
 * in widget components that rely on referential equality.
 */
const EMPTY_CONFIG: Record<string, unknown> = {};

/**
 * Props for the WidgetWithContext wrapper component.
 */
interface WidgetWithContextProps {
    /**
     * Widget-type id naming the component to load and render. A string
     * rather than the component itself, so a server tree can pass it.
     */
    widgetId: string;

    /**
     * Pre-fetched widget data from SSR.
     */
    data: unknown;

    /**
     * Operator-editable per-placement instance configuration, forwarded
     * to the widget component so it can branch on the same config its
     * backend data fetcher received. Defaults to `{}` when the placement
     * carries no overrides.
     */
    instanceConfig?: Record<string, unknown>;

    /**
     * Plugin ID for creating namespaced context, and for choosing which
     * plugin's widget chunk to load.
     */
    pluginId: string;

    /**
     * Current URL path where the widget is rendering.
     */
    route: string;

    /**
     * Route parameters extracted from the URL path.
     */
    params: Record<string, string>;
}

/**
 * Client component wrapper that loads a widget and provides its plugin context.
 *
 * Picks the widget's component from the core map by widget id, or else from
 * the generated map by plugin id, whose component takes the widget id as a
 * prop. Both maps hold `next/dynamic` components, so only the widgets a page
 * shows are downloaded, and each brings its own Suspense boundary with no
 * fallback. On the server, `next/dynamic` links the chunk's stylesheet and
 * its widget HTML follows in the same response, so the widget arrives
 * rendered and styled. During hydration React keeps that HTML on screen
 * until the chunk arrives. After a client-side navigation to a page with a
 * widget type not loaded yet, the widget appears when its chunk arrives. A
 * widget found in neither map renders the missing-widget stand-in.
 *
 * Core is checked first so a core type resolves without depending on the
 * generated file. Core ids are namespaced under `core:` or a core module's
 * id and never overlap plugin ids in practice, but the order keeps the
 * choice deterministic.
 *
 * Creates a plugin-specific context with proper WebSocket namespacing and
 * passes it to the widget component along with the SSR data. This enables
 * widgets to use dependency-injected layout components, UI primitives,
 * and real-time updates without importing directly from the frontend app.
 *
 * Also passes route and params to enable context-aware rendering. For example,
 * a widget on `/[...slug]` can access `params.slug` to display page-specific
 * content.
 *
 * @param props - Widget id, data, pluginId, route, and params
 * @returns The widget component rendered with context
 */
export function WidgetWithContext({
    widgetId,
    data,
    instanceConfig,
    pluginId,
    route,
    params
}: WidgetWithContextProps) {
    // Memoize context creation to avoid recreating on every render
    const context = useMemo(() => createPluginContext(pluginId), [pluginId]);
    const CoreWidget = coreWidgetComponents[widgetId];
    const PluginWidget = pluginWidgetComponents[pluginId];
    const widgetProps = {
        data,
        context,
        route,
        params,
        instanceConfig: instanceConfig ?? EMPTY_CONFIG
    };

    let result: JSX.Element;
    if (CoreWidget) {
        result = <CoreWidget {...widgetProps} />;
    } else if (PluginWidget) {
        result = <PluginWidget widgetId={widgetId} {...widgetProps} />;
    } else {
        result = <MissingWidget widgetId={widgetId} data={data} />;
    }

    return result;
}
