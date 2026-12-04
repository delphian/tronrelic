/**
 * @fileoverview Lists the menu icon names that widgets on a page draw from their own widget data.
 *
 * Most menu icons live on menu nodes, which the root layout already fetches
 * per visitor. The sign-in button's slide-out tray is the exception: its
 * links, each with a Lucide icon name, arrive in the `core:auth-button`
 * widget's data instead. The root layout renders every menu icon on the
 * server so the browser never loads the whole `lucide-react` library, and it
 * needs these names too, or opening the tray would trigger that download.
 *
 * @module frontend/components/widgets/collectWidgetIconNames
 */

import type { IAuthButtonLink, IWidgetData } from '@/types';

/** Widget-type id of the sign-in / profile button, whose tray links carry icon names. */
const AUTH_BUTTON_WIDGET_TYPE_ID = 'core:auth-button';

/**
 * List the icon names one widget draws through `MenuNodeIcon`, or none.
 *
 * @param widget - One resolved widget, top level or nested.
 * @returns The icon names in the widget's own data. Malformed entries are
 *   skipped, because the backend normalises the links and anything else is
 *   not something the tray would draw.
 */
function iconNamesOf(widget: IWidgetData): string[] {
    let names: string[] = [];
    if (widget.id === AUTH_BUTTON_WIDGET_TYPE_ID) {
        const links = (widget.data as { links?: unknown } | null)?.links;
        if (Array.isArray(links)) {
            names = links
                .map(link => (link as Partial<IAuthButtonLink> | null)?.icon)
                .filter((icon): icon is string => typeof icon === 'string' && icon !== '');
        }
    }
    return names;
}

/**
 * Collect the distinct icon names drawn from widget data in a resolved
 * widget bundle, including widgets nested in a layout group.
 *
 * @param widgets - The widgets resolved for the current route, top level
 *   first, with layout-group children under `children`.
 * @returns Each icon name once, in the order first seen, for the layout to
 *   render on the server alongside the menu trees' icons.
 */
export function collectWidgetIconNames(widgets: readonly IWidgetData[]): string[] {
    const names = new Set<string>();
    const pending: IWidgetData[] = [...widgets];

    while (pending.length > 0) {
        const widget = pending.shift()!;
        iconNamesOf(widget).forEach(name => names.add(name));
        pending.push(...(widget.children ?? []));
    }

    return Array.from(names);
}
