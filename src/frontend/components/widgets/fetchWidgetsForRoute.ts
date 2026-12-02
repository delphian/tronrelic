/**
 * @fileoverview Server-side fetch of the widgets placed on a route.
 *
 * Layouts and pages call this while rendering so widget data arrives in the
 * first HTML. It calls the backend's `GET /api/widgets` over the Docker
 * network with the page's language and the visitor's forwarded headers, and
 * returns an empty bundle on any failure so a widget outage never breaks the
 * page.
 */

import { headers } from 'next/headers';
import type { IZoneLayoutConfig } from '@/types';
import type { WidgetData } from './types';
import { widgetsRequestPath } from './widgetsRequestPath';
import { getServerSideApiUrl } from '../../lib/api-url';
import { pickVisitorHeaders } from '../../lib/pickVisitorHeaders';
import { LANGUAGE_REQUEST_HEADER } from '../../modules/localization';

/**
 * SSR widget bundle: the resolved widgets for a route plus the effective
 * flexbox layout for every zone, keyed by zone id. The layout map lets a
 * `<WidgetZone>` arrange its widgets as flex items without a second
 * request. Empty objects on fetch failure so callers render an empty,
 * default-laid-out page rather than crashing.
 */
export interface IWidgetBundle {
    widgets: WidgetData[];
    zones: Record<string, IZoneLayoutConfig>;
}

/**
 * Fetch widgets for a specific route during SSR.
 *
 * This function is called from Next.js server components to fetch widget data
 * before rendering the page. It follows the same pattern as fetchActiveThemes()
 * used in the root layout.
 *
 * Uses internal Docker URL (SITE_BACKEND) for container-to-container communication
 * during SSR. The external apiUrl doesn't resolve from inside containers.
 *
 * The page's language is read from the request and forwarded, so each
 * widget's data fetcher receives it as `placement.language`. The visitor's
 * headers are forwarded too, so a per-visitor widget type's fetcher sees the
 * same visitor the page does.
 *
 * @param route - URL path to fetch widgets for (e.g., '/', '/tools/energy-estimator')
 * @param params - Optional route parameters (e.g., { slug: 'about-us' })
 * @returns The widget bundle: pre-fetched widgets plus each zone's layout
 *
 * @example
 * ```tsx
 * // In layout.tsx or page.tsx
 * export default async function CoreLayout({ children }) {
 *     const widgets = await fetchWidgetsForRoute('/');
 *
 *     return (
 *         <div>
 *             <WidgetZone name="main-before" widgets={widgets} route="/" params={{}} />
 *             {children}
 *             <WidgetZone name="main-after" widgets={widgets} route="/" params={{}} />
 *         </div>
 *     );
 * }
 *
 * // For dynamic routes with params
 * export default async function PageLayout({ params }) {
 *     // A [...slug] catch-all resolves slug to string[]; params is a Promise in Next.js 15
 *     const { slug } = await params;
 *     const path = slug.join('/');
 *     const route = `/${path}`;
 *     const routeParams = { slug: path };
 *     const widgets = await fetchWidgetsForRoute(route, routeParams);
 *
 *     return (
 *         <div>
 *             <WidgetZone name="main-before" widgets={widgets} route={route} params={routeParams} />
 *             {children}
 *         </div>
 *     );
 * }
 * ```
 */
export async function fetchWidgetsForRoute(
    route: string,
    params: Record<string, string> = {}
): Promise<IWidgetBundle> {
    try {
        const backendUrl = getServerSideApiUrl();

        // The page's language, so a widget whose content is translated
        // serves it in that language. Read from the header the middleware
        // sets on every request it routes (it always overwrites a value the
        // visitor sends), which spares every caller from passing it.
        const requestHeaders = await headers();
        const language = requestHeaders.get(LANGUAGE_REQUEST_HEADER);
        const url = `${backendUrl}/api${widgetsRequestPath(route, params, language)}`;

        const response = await fetch(url, {
            // The visitor's headers, so a widget type registered as
            // per-visitor renders for this visitor's location and address
            // rather than for this container.
            headers: pickVisitorHeaders(requestHeaders),
            // Disable Next.js caching - widgets can have dynamic data, and
            // the forwarded headers would split the cache per visitor anyway.
            cache: 'no-store',
            signal: AbortSignal.timeout(6000) // 6 second timeout (backend has 5s, add 1s for network)
        });

        if (!response.ok) {
            console.error('Failed to fetch widgets:', response.status);
            return { widgets: [], zones: {} };
        }

        const data = await response.json();
        return {
            widgets: data.widgets || [],
            zones: data.zones || {}
        };
    } catch (error) {
        console.error('Error fetching widgets:', error);
        return { widgets: [], zones: {} };
    }
}
