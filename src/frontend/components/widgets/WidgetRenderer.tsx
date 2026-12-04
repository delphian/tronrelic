/**
 * @fileoverview Renders one widget's registered component with its data.
 *
 * A widget can appear in a zone, drawn by `WidgetZone`, or embedded in a page
 * or post body, drawn by `EmbeddedWidgetContent`. Both render it the same way
 * and wrap it in the same plugin context, so this is the one place that does
 * it.
 *
 * The file carries no `'use client'` directive and uses no hooks, so it
 * renders in a server tree (a zone, a CMS page) and in a client tree (a plugin
 * page that renders an embedded body through its context) alike. It hands
 * `WidgetWithContext` the widget id rather than the component, because only
 * serializable props can pass from a server tree to a client component, and
 * so that the widget registries stay out of the server component graph.
 */

import type { WidgetData } from './types';
import { WidgetWithContext } from './WidgetWithContext';

/**
 * Props for the widget renderer.
 */
export interface IWidgetRendererProps {
    /** Widget data including the SSR-fetched content. */
    widget: WidgetData;
    /** Current URL path where the widget is rendering. */
    route: string;
    /** Route parameters extracted from the URL path. */
    params: Record<string, string>;
}

/**
 * Render a single widget through `WidgetWithContext`, which loads its
 * component on demand. A widget with no registered component shows its data
 * in development and renders nothing in production.
 *
 * @param props - See {@link IWidgetRendererProps}.
 * @returns The widget.
 */
export function WidgetRenderer({ widget, route, params }: IWidgetRendererProps) {
    return (
        <WidgetWithContext
            widgetId={widget.id}
            data={widget.data}
            instanceConfig={widget.instanceConfig}
            pluginId={widget.pluginId}
            route={route}
            params={params}
        />
    );
}
