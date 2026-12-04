'use client';

import { useMemo, type ReactNode } from 'react';
import { Provider } from 'react-redux';
import { createStore } from '../store';
import { SocketBridge } from '../components/socket/SocketBridge';
import { CoreToastHandler } from '../components/socket/CoreToastHandler';
import { NotificationHandler } from '../components/socket/NotificationHandler';
import { ToastProvider, ToastViewport } from '../components/ui/ToastProvider';
import { ModalProvider, ModalViewport } from '../components/ui/ModalProvider';
import { PluginLoader } from '../components/plugins/PluginLoader';
import { FrontendPluginContextProvider } from '../lib/frontendPluginContext';
// Direct imports avoid pulling component CSS via barrel exports
import { SessionProvider } from '../modules/user/components/SessionProvider';
import { PageViewTracker } from '../modules/user/components/PageViewTracker';
import { MenuSeedProvider } from '../modules/menu/components/MenuSeedProvider';
import { MenuIconSeedProvider } from '../modules/menu/components/MenuIconSeedProvider';
import type { IMenuSeed, MenuIconSeed } from '../modules/menu/types';
import type { ISSRSession } from '../modules/user/lib/session-server';
import { LocalizationProvider, ENGLISH_SEED } from '../modules/localization/components/LocalizationProvider';
import type { ILocalizationSeed } from '../modules/localization/types';
import { ConsentProvider, DISABLED_CONSENT_SEED } from '../modules/consent/components/ConsentProvider';
import { ConsentBanner } from '../modules/consent/components/ConsentBanner';
import { GoogleAdsTag } from '../modules/consent/components/GoogleAdsTag';
import type { IConsentSeed } from '../modules/consent/types';

// Re-export the SSR session shape for layout.tsx
export type { ISSRSession };

/** Seeds used when the layout passes none; module-level so its identity is stable. */
const EMPTY_MENU_SEEDS: Record<string, IMenuSeed> = {};

/** Icon seed used when the layout passes none, so every menu icon loads lazily; module-level for a stable identity. */
const EMPTY_MENU_ICONS: MenuIconSeed = {};

interface ProvidersProps {
    children: ReactNode;
    /**
     * Better Auth session resolved during SSR. Seeds the SessionProvider so
     * logged-in visitors don't flash signed-out on first paint. Better Auth
     * is the sole identity layer — the legacy UUID Redux preload was removed
     * in the Phase 6 cutover.
     */
    ssrSession?: ISSRSession | null;
    /**
     * Menu trees the root layout fetched for this visitor, keyed by
     * namespace. The main menu is a widget, and widget data is shared by
     * every visitor, so its per-visitor tree reaches the widget through
     * `MenuSeedProvider` instead of the widget payload.
     */
    ssrMenus?: Record<string, IMenuSeed>;
    /**
     * Menu icons the root layout rendered on the server, keyed by Lucide
     * export name. Seeds `MenuIconSeedProvider` so `MenuNodeIcon` draws them
     * without loading the whole `lucide-react` library in the browser.
     */
    ssrMenuIcons?: MenuIconSeed;
    /**
     * Language, live-language snapshot, and translation catalog the root
     * layout resolved for this request. Seeds `LocalizationProvider` so the
     * first browser render shows the same text the server rendered.
     */
    ssrLocalization?: ILocalizationSeed;
    /**
     * Consent settings and this visitor's resolved consent state. Seeds
     * `ConsentProvider` so the banner, the page-view tracker, and the Google
     * Ads tag decide the same way in the first browser render as on the
     * server.
     */
    ssrConsent?: IConsentSeed;
}

/**
 * Compose every provider the application needs, in the order each depends
 * on the ones outside it.
 *
 * @param props - The page subtree plus the session and menu trees resolved during SSR.
 * @returns The subtree wrapped in every provider.
 */
export function Providers({ children, ssrSession, ssrMenus, ssrMenuIcons, ssrLocalization, ssrConsent }: ProvidersProps) {
    // Memoize the store so it survives re-renders. No SSR slice is preloaded
    // — identity is seeded into the SessionProvider via React context, not
    // Redux.
    const store = useMemo(() => createStore(), []);

    return (
        <Provider store={store}>
            {/* A toast body and a modal body are drawn through a React portal,
                and a portal renders from the tree position of the component
                that created it rather than from the DOM node it targets. That
                is why the toast and modal markup is not emitted by the
                providers themselves: the two viewport components below sit at
                the bottom of the stack, so a toast or a dialog can reach every
                provider here. Before that split, a toast rendering
                `TronAddress` — which the whale alert does — threw, because
                `TronAddress` calls `useModal` and the toast markup came out
                above `ModalProvider`.

                Both viewports must stay inside every provider a toast or modal
                body may use. Moving either one higher brings that failure back
                for whichever context it is lifted above. */}
            {/* Localization sits above every provider that draws text, so a
                toast or dialog body translates the same way page content does. */}
            <LocalizationProvider seed={ssrLocalization ?? ENGLISH_SEED}>
                {/* Consent sits above everything that sets cookies or sends
                    analytics, so the page-view tracker and the Google Ads tag
                    read the visitor's choice from the same place the banner
                    writes it. */}
                <ConsentProvider seed={ssrConsent ?? DISABLED_CONSENT_SEED}>
                    <SessionProvider initialSession={ssrSession ?? null}>
                        <ToastProvider>
                            <ModalProvider>
                                <FrontendPluginContextProvider>
                                    {/* Wraps the viewports as well as the page, so a
                                        dialog that draws a menu icon also finds it in
                                        the server-rendered seed. */}
                                    <MenuIconSeedProvider icons={ssrMenuIcons ?? EMPTY_MENU_ICONS}>
                                        <SocketBridge />
                                        <CoreToastHandler />
                                        {/* Per-user notification toasts (identity-room targeted),
                                            sibling to the global CoreToastHandler. */}
                                        <NotificationHandler />
                                        <PluginLoader />
                                        <PageViewTracker />
                                        <GoogleAdsTag />
                                        <MenuSeedProvider seeds={ssrMenus ?? EMPTY_MENU_SEEDS}>
                                            {children}
                                        </MenuSeedProvider>
                                        {/* Above the page, below toasts and dialogs:
                                            the viewports after it paint over it. */}
                                        <ConsentBanner />
                                        <ToastViewport />
                                        <ModalViewport />
                                    </MenuIconSeedProvider>
                                </FrontendPluginContextProvider>
                            </ModalProvider>
                        </ToastProvider>
                    </SessionProvider>
                </ConsentProvider>
            </LocalizationProvider>
        </Provider>
    );
}
