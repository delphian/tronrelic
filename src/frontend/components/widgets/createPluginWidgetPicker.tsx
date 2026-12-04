/**
 * @fileoverview Turns one plugin's widget map into a single renderable component.
 *
 * `widgets.generated.ts` holds one `next/dynamic` component per plugin rather
 * than one per widget, because the generator knows each plugin's widget module
 * but not the widget ids inside it. That component resolves to the picker this
 * module builds, which takes the widget id as a prop and renders the matching
 * component from the plugin's map. A widget id the map does not contain renders
 * the missing-widget stand-in, so one bad placement never breaks its zone.
 *
 * @module frontend/components/widgets/createPluginWidgetPicker
 */

import type { ComponentType } from 'react';
import type { IWidgetComponentProps, WidgetComponent } from '@/types';
import { MissingWidget } from './MissingWidget';

/**
 * Props for a plugin's widget picker: the usual widget props plus the id of
 * the widget to draw.
 */
export interface IPluginWidgetProps extends IWidgetComponentProps {
    /** Widget-type id selecting the component from the plugin's map. */
    widgetId: string;
}

/**
 * Build the picker component for one plugin's widgets.
 *
 * @param widgets - The plugin's validated `widgetComponents` map, or an empty
 *   map when its module failed to load or exported nothing usable.
 * @returns A component that renders the widget the `widgetId` prop names.
 */
export function createPluginWidgetPicker(
    widgets: Record<string, WidgetComponent>
): ComponentType<IPluginWidgetProps> {
    /**
     * Render one widget from the plugin's map, or the stand-in when the map
     * has no entry for the id.
     *
     * @param props - The widget id and the props to forward to the widget.
     * @returns The selected widget, or the missing-widget stand-in.
     */
    function PluginWidget({ widgetId, ...props }: IPluginWidgetProps) {
        const Widget = widgets[widgetId];
        return Widget
            ? <Widget {...props} />
            : <MissingWidget widgetId={widgetId} data={props.data} />;
    }

    return PluginWidget;
}
