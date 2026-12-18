/**
 * Server wrapper component for plugin pages with widget zone support.
 *
 * This component wraps the client-side PluginPageHandler with server-rendered
 * widget zones, enabling plugins to inject UI components into other plugin pages
 * without any custom plugin code.
 *
 * Widget zones provided:
 * - plugin-content:before - Above the plugin page content
 * - plugin-content:after - Below the plugin page content
 *
 * Plugins target these zones by calling registerWidget on the unified
 * widgets service (`IWidgetsService`, published on the service registry
 * as `'widgets'`). The default placement points the widget at a zone
 * and a route filter; operators can later override either from
 * /system/widgets.
 *
 * Context-aware widgets can access route information through the `route` and
 * `params` props passed to widget components. For plugin pages, the route is
 * the slug and params is an empty object (plugin-internal routing is handled
 * by the plugin itself).
 *
 * @example
 * // In plugin backend init()
 * const widgets = context.services.get<IWidgetsService>('widgets');
 * if (widgets) {
 *     await widgets.registerWidget({
 *         id: 'my-plugin:promo-banner',
 *         label: 'Promo Banner',
 *         description: 'Cross-plugin promo strip.',
 *         defaultZoneId: 'plugin-content:before',
 *         defaultRoutes: ['/other-plugin'],
 *         defaultOrder: 10,
 *         defaultTitle: 'Promo Banner',
 *         defaultDataFetcher: async (route, params) => ({
 *             message: 'Check out my plugin!'
 *         })
 *     }, manifest.id);
 * }
 */

import { WidgetZone, fetchWidgetsForRoute } from './widgets';
import { PluginPageHandler } from './PluginPageHandler';
import styles from './PluginPageWithZones.module.scss';

interface PluginPageWithZonesProps {
    slug: string;
    /**
     * The plugin the catch-all route resolved the request to, forwarded to
     * PluginPageHandler so the browser renders that plugin's component for
     * this page rather than whichever component matches the slug.
     */
    pluginId: string;
    /**
     * The page's path as the plugin registered it, wildcard included, used
     * with `pluginId` to find the component.
     */
    pagePath: string;
    /**
     * Server-fetched initial data from the plugin's IPageConfig.serverDataFetcher,
     * forwarded to the plugin component via PluginPageHandler. Plugins use this
     * for SSR-rendered body content (e.g., bazi-fortune's day pillar) so the
     * initial HTML contains real data instead of placeholders.
     */
    initialData?: unknown;
}

/**
 * Render a plugin page with widget zones for cross-plugin content injection.
 *
 * Holds no content about any particular plugin. A plugin's page text, its
 * structured data (IPageConfig.structuredData, injected by the catch-all route
 * at src/frontend/app/[lang]/(site)/[...slug]/page.tsx), and any explanatory copy all belong
 * to the plugin itself, so core never has to know what one plugin's page says.
 *
 * The page and its two zones share one wrapper that spaces them a page gap
 * apart. The zones are siblings of the page, so the page's own gap does not
 * reach them, and a widget in either zone would otherwise touch the page. An
 * empty zone renders nothing and so adds no gap, and `WidgetZone` hides a
 * zone whose placements are all hidden at the current screen width, so that
 * zone adds none either.
 *
 * @param slug - The URL path for the plugin page (e.g., '/whales', '/memo-tracker')
 * @param pluginId - The plugin the route resolved the request to, forwarded to
 *   PluginPageHandler for the component lookup
 * @param pagePath - The page's registered path, forwarded with `pluginId`
 * @param initialData - Optional SSR-fetched data forwarded to the plugin component
 */
export async function PluginPageWithZones({ slug, pluginId, pagePath, initialData }: PluginPageWithZonesProps) {
    // For plugin pages, the slug is the route and params are empty
    // (plugin-internal param parsing is handled by the plugin's page component)
    const route = slug;
    const params: Record<string, string> = {};

    const { widgets, zones } = await fetchWidgetsForRoute(route, params);

    return (
        <div className={styles.layout}>
            <WidgetZone name="plugin-content:before" widgets={widgets} layout={zones['plugin-content:before']} route={route} params={params} />
            <PluginPageHandler pluginId={pluginId} pagePath={pagePath} initialData={initialData} />
            <WidgetZone name="plugin-content:after" widgets={widgets} layout={zones['plugin-content:after']} route={route} params={params} />
        </div>
    );
}
