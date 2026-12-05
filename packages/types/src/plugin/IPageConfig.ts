/**
 * A plugin page as the browser sees it: its declaration plus the component
 * that draws it.
 *
 * A plugin's `frontend.ts` lists these in `IPlugin.pages` and
 * `IPlugin.adminPages`, and only the browser bundle's plugin registry reads
 * them. The server reads the component-free `IPluginPageDeclaration` from the
 * plugin's `pages.ts` instead, for the reason given on that type.
 */
import type { ComponentType } from 'react';
import type { IFrontendPluginContext } from './IFrontendPluginContext.js';
import type { IPluginPageDeclaration } from './IPluginPageDeclaration.js';

/**
 * Page configuration for plugin routes.
 *
 * Maps a declared page to the React component that renders it, so a plugin
 * owns its full-stack feature, including UI presentation, SEO metadata, and
 * server-side data fetching, without modifying core routing infrastructure.
 * Build one by spreading the page's declaration from `pages.ts` and adding
 * `component`, so the path and fetchers the server uses and the component the
 * browser renders cannot drift apart.
 *
 * Plugin page components receive an IFrontendPluginContext prop containing UI
 * components, API client, WebSocket access, and other utilities needed to build
 * features without importing from the frontend app. They optionally receive
 * `initialData` produced server-side by `serverDataFetcher`, enabling true SSR
 * of plugin pages.
 */
export interface IPageConfig extends IPluginPageDeclaration {
    /**
     * React component to render for this route.
     *
     * The component receives IFrontendPluginContext as a prop, providing access
     * to UI components, charts, API client, and WebSocket for real-time updates.
     * It optionally receives `initialData` produced by `serverDataFetcher` —
     * plugins that pre-fetch data server-side should accept this prop and use
     * it as initial state instead of fetching in useEffect.
     *
     * @example
     * ```typescript
     * function MyPage({ context, initialData }: { context: IFrontendPluginContext; initialData?: { items: Item[] } }) {
     *     const { ui, api, websocket } = context;
     *     const [items, setItems] = useState(initialData?.items ?? []);
     *     return <ui.Card>...</ui.Card>;
     * }
     * ```
     */
    component: ComponentType<{
        context: IFrontendPluginContext;
        /**
         * SSR-fetched data forwarded by the catch-all route from
         * `serverDataFetcher`. Typed as `unknown` so plugin authors are
         * forced to narrow (cast or runtime-validate) before use, rather
         * than silently relying on a shape the fetcher might not return.
         */
        initialData?: unknown;
    }>;
}
