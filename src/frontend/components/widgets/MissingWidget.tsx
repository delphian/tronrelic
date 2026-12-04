/**
 * @fileoverview Stand-in for a widget whose component cannot be found.
 *
 * A placement can name a widget type whose component the frontend does not
 * have, such as a plugin that forgot to export it, or whose chunk failed to
 * load. Development shows the widget's data so the gap is easy to spot, and
 * production renders nothing, so one missing widget never breaks its zone.
 *
 * @module frontend/components/widgets/MissingWidget
 */

/**
 * Props for the missing-widget stand-in.
 */
export interface IMissingWidgetProps {
    /** The widget-type id that has no component, shown so the developer knows which export to add. */
    widgetId: string;

    /** The widget's SSR data, shown in development to make the placement easy to identify. */
    data: unknown;
}

/**
 * Render the development notice with the widget's data, or nothing.
 *
 * One component serves every missing widget, with the id passed as a prop,
 * so its identity stays the same across renders and React never remounts it.
 *
 * @param props - The missing widget's id and data.
 * @returns The notice in development, and null in production.
 */
export function MissingWidget({ widgetId, data }: IMissingWidgetProps) {
    let result: JSX.Element | null = null;
    if (process.env.NODE_ENV === 'development') {
        result = (
            <div className="surface surface--padding-md border border-dashed border-border">
                <p className="text-sm text-muted mb-2">
                    Widget: <code>{widgetId}</code> (no component registered)
                </p>
                <p className="text-xs text-muted mb-2">
                    Export this widget from <code>src/frontend/widgets/index.ts</code>
                </p>
                <pre className="text-xs overflow-auto max-h-48 bg-surface-elevated p-2 rounded">
                    {JSON.stringify(data, null, 2)}
                </pre>
            </div>
        );
    }
    return result;
}
