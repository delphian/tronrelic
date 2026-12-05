/**
 * Catch-all route for plugin admin pages under /system/plugins/.
 *
 * Plugin admin pages render here, rather than in the site-wide catch-all, so
 * they sit inside the system layout with its auth gate and navigation. A path
 * that no enabled plugin registers returns 404.
 */
import { notFound } from 'next/navigation';
import { PluginPageWithZones } from '../../../../../../../components/PluginPageWithZones';
import { runPluginServerDataFetcher } from '../../../../../../../lib/runPluginServerDataFetcher';
import { getEnabledPluginPageConfig } from '../../../../../../../lib/serverPluginRegistry';

/**
 * Dynamic route params for plugin admin pages.
 */
interface IPageParams {
    /** Language segment the middleware routed to; passed on to the page's fetcher. */
    lang: string;
    slug: string[];
}

/**
 * Catch-all route for plugin admin pages under /system/plugins/.
 *
 * This route handles plugin admin pages like:
 * - /system/plugins/telegram-bot/settings
 * - /system/plugins/whale-alerts/config
 *
 * Why this exists:
 * Plugin admin pages need to be rendered within the system layout to inherit
 * the SystemNavSSR component (system navigation menu). Without this catch-all
 * route, plugin admin pages would be handled by the root catch-all route at
 * `[...slug]/page.tsx`, which doesn't include the system layout.
 *
 * This route inherits the system layout from `app/[lang]/(site)/(core)/system/layout.tsx`,
 * which provides:
 * - SystemAuthProvider - Authentication state management
 * - SystemAuthGate - Login form and access control
 * - SystemNavSSR - Server-side rendered navigation menu
 *
 * Architecture:
 * 1. User navigates to /system/plugins/telegram-bot/settings
 * 2. Next.js matches this catch-all route (within system layout)
 *    - If no enabled plugin registers the path, the route calls notFound()
 * 3. The page's serverDataFetcher, if it declares one, runs here so the
 *    component receives `initialData`, exactly as a public plugin page does
 * 4. PluginPageWithZones fetches widgets and wraps with widget zones
 * 5. PluginPageHandler finds the component for the plugin and path resolved in step 2
 * 6. Plugin component renders with system navigation and widget zones visible
 *
 * The fetcher runs without the visitor's cookies, so it can only use data
 * that is public anyway. An admin page that shows plugin configuration or
 * other admin-only data loads it in the browser from the plugin's
 * `/api/plugins/<id>/system/**` routes after mount instead.
 *
 * @param params - Next.js route params containing slug array
 * @returns Plugin page component wrapped in system layout
 */
export default async function PluginAdminPage({ params }: { params: Promise<IPageParams> }) {
    // Reconstruct full path including /system/plugins prefix
    const { lang, slug } = await params;
    const fullSlug = '/system/plugins/' + slug.join('/');

    // A path no enabled plugin registers must answer 404. Rendering it anyway
    // returns a 200 with an empty body, because PluginPageHandler draws
    // nothing for an unknown slug.
    const pageConfig = await getEnabledPluginPageConfig(fullSlug);
    if (!pageConfig) {
        notFound();
    }

    const initialData = await runPluginServerDataFetcher(pageConfig, fullSlug, lang);

    return <PluginPageWithZones slug={fullSlug} pluginId={pageConfig.pluginId} pagePath={pageConfig.path} initialData={initialData} />;
}
