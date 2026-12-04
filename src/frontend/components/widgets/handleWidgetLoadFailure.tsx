/**
 * @fileoverview Recovery for a core widget whose chunk fails to load.
 *
 * A chunk can disappear between deploys, so a browser holding an older page
 * can ask for a file the server no longer has. Without a handler the rejected
 * import reaches the nearest error boundary and takes the surrounding page
 * section down with it. Each core loader in `widgets.core.ts` ends with
 * `.catch(handleWidgetLoadFailure(id))`, which logs the failure and resolves
 * to the missing-widget stand-in instead.
 *
 * @module frontend/components/widgets/handleWidgetLoadFailure
 */

import type { IWidgetComponentProps, WidgetComponent } from '@/types';
import { MissingWidget } from './MissingWidget';

/**
 * Build the `.catch` handler for one core widget's loader.
 *
 * @param widgetId - The widget-type id the loader belongs to, named in the
 *   logged error and in the development stand-in.
 * @returns A handler that logs the error and resolves to a component which
 *   renders the stand-in for that widget id.
 */
export function handleWidgetLoadFailure(widgetId: string): (error: unknown) => WidgetComponent {
    /**
     * Log the failed import and hand `next/dynamic` the stand-in to render.
     *
     * @param error - The rejection from the widget's `import()`.
     * @returns The stand-in component for this widget id.
     */
    function onLoadFailure(error: unknown): WidgetComponent {
        console.error(`[widgets] Failed to load the component for widget '${widgetId}'.`, error);

        /**
         * Render the stand-in under the id this loader was built for, since
         * a core widget receives no id in its props.
         */
        function FailedWidget({ data }: IWidgetComponentProps) {
            return <MissingWidget widgetId={widgetId} data={data} />;
        }

        return FailedWidget;
    }

    return onLoadFailure;
}
