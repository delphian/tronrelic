'use client';

import React, { createContext, useContext, useMemo } from 'react';
import type {
    IFrontendPluginContext,
    IUIComponents,
    ILayoutComponents,
    IChartComponents,
    ISystemComponents,
    IApiClient,
    IWebSocketClient,
    IPluginUserState,
    ITranslator
} from '@/types';
import { ADMIN_GROUP_ID } from '@/types';
import { Card } from '../components/ui/Card';
import { Panel } from '../components/ui/Panel';
import { FigureList } from '../components/ui/FigureList';
import { PriceRail } from '../components/ui/PriceRail';
import { Sparkline } from '../components/ui/Sparkline';
import { Badge } from '../components/ui/Badge';
import { Skeleton } from '../components/ui/Skeleton';
import { Spinner } from '../components/ui/Spinner';
import { SpriteIcon, IconSpriteScope } from '../components/ui/SpriteIcon';
import { StatTile, StatGrid } from '../components/ui/StatTile';
import { Button } from '../components/ui/Button';
import { CopyButton } from '../components/ui/CopyButton';
import { IconButton } from '../components/ui/IconButton';
import { Switch } from '../components/ui/Switch';
import { SegmentedControl } from '../components/ui/SegmentedControl';
import { Input } from '../components/ui/Input';
import { Select } from '../components/ui/Select';
import { Textarea } from '../components/ui/Textarea';
import { Field } from '../components/ui/Field';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { ClientTime } from '../components/ui/ClientTime';
import { Tooltip } from '../components/ui/Tooltip';
import { TronAddress } from '../components/ui/TronAddress';
import { TronContractAddress } from '../components/ui/TronContractAddress';
import { TronTransactionId } from '../components/ui/TronTransactionId';
import { LazyIconPickerModal as IconPickerModal } from '../components/ui/IconPickerModal';
import { AccountPicker } from '../components/ui/AccountPicker';
import { AddressSelector } from '../components/ui/AddressSelector';
import { Table, Thead, Tbody, Tr, Th, Td } from '../components/ui/Table';
import { SiteLink } from '../components/ui/SiteLink';
import { Pagination } from '../components/ui/Pagination';
import { useModal as useModalHook } from '../components/ui/ModalProvider';
import { useToast as useToastHook } from '../components/ui/ToastProvider';
import { LineChart } from '../features/charts/components/LineChart';
import { BarChart } from '../features/charts/components/BarChart';
import { SchedulerMonitor } from '../modules/scheduler';
import { CollectionBrowser, ClickHouseTableBrowser } from '../modules/database';
import { SystemLogsMonitor } from '../modules/logs';
import { AiToolSchemaView } from '../modules/ai-tools';
import { ContentTranslations, TranslationStatusBadges } from '../modules/content';
import { PageBootstrapPanel } from '../modules/pages';
import { Page, PageHeader, AdminPage, Stack, Grid, Section } from '../components/layout';
// Imported by direct path, not the layout barrel: the barrel is kept
// client-safe and excludes MenuNav (MenuNavSSR pulls next/headers). SubMenu
// wraps only the client-safe MenuNavClient, so importing the file directly
// keeps server-only code out of this client bundle.
import { SubMenu } from '../components/layout/MenuNav/SubMenu';
import { useAuthSession } from '../modules/user/components/SessionProvider';
// Imported directly rather than through the `modules/user` barrel for the same
// reason SessionProvider is: the barrel pulls every user component's CSS into
// the bundle of whatever imports it.
import { useSignInDialog } from '../modules/user/hooks/useSignInDialog';
import { getSocket } from './socketClient';
import { getRuntimeConfig } from './runtimeConfig';
import { sendJsonBeacon } from './sendJsonBeacon';
import { withRequestTimeout } from './withRequestTimeout';
import { useFilePicker } from './filePickerRegistry';
// Imported by file, not through the widgets module barrel, so the admin
// editor components behind that barrel stay out of this bundle.
import { useWidgetEmbedPicker } from '../modules/widgets/hooks/useWidgetEmbedPicker';
import { LazyEmbeddedWidgetContent } from '../components/widgets/LazyEmbeddedWidgetContent';
import { useImageGen } from './imageGenRegistry';
// Imported by direct path: the localization barrel also exports components
// with stylesheets, which this client bundle has no use for.
import { useTranslation } from '../modules/localization/hooks/useTranslation';
import { useLocalizedHref } from '../modules/localization/hooks/useLocalizedHref';
import { useNumberFormat } from '../modules/localization/hooks/useNumberFormat';

/**
 * Build the `useTranslation` hook a plugin receives on its context.
 *
 * Each plugin gets a hook bound to its own id, so its keys land in its own
 * namespace and can never collide with core's or another plugin's. The global
 * context, which has no plugin id, gets a hook bound to `core`.
 *
 * @param namespace - Plugin id, or `core` for the global context.
 * @returns A hook returning the translator for that namespace.
 */
function createTranslationHook(namespace: string): () => ITranslator {
    /**
     * Return the translator for the bound namespace in the current page's language.
     *
     * @returns The translator.
     */
    return function useNamespacedTranslation(): ITranslator {
        return useTranslation(namespace);
    };
}

/** Translation hook for the global context, which belongs to no plugin. */
const useCoreTranslation = createTranslationHook('core');

/**
 * How long a plugin's read may take, in milliseconds. It is above 60 seconds
 * because some plugin routes wait that long on an outside service, such as
 * Telegram, before they answer.
 */
const GET_TIMEOUT_MS = 90_000;

/**
 * API client implementation for frontend plugins.
 *
 * Provides a simple interface for making authenticated requests to the
 * backend without requiring plugins to manage base URLs, headers, or
 * error handling. The base URL is read from SSR-injected runtime config
 * via `getRuntimeConfig().apiUrl`, so universal Docker images resolve
 * the correct backend per domain without rebuilding.
 *
 * Authentication rides the same-origin Better Auth session cookie. The
 * cookie is HttpOnly, set by the auth pipeline on sign-in, and travels
 * automatically with `credentials: 'include'`. The client does not — and
 * cannot — read any admin secret from `localStorage`. Admin endpoints
 * validate the session cookie via `requireAdmin` middleware (which also
 * accepts the service-token path for CI/scripts that don't run in a browser).
 */
class ApiClient implements IApiClient {
    private _baseUrl: string | null = null;

    /**
     * Resolved API base URL, cached after first access.
     *
     * Why a lazy getter: `FrontendPluginContextProvider` instantiates
     * `ApiClient` inside a `useMemo` factory, which Next.js runs during
     * the SSR pass of every client component. `getRuntimeConfig()`
     * throws when `typeof window === 'undefined'`, so resolving the URL
     * in the constructor crashed every page render. Deferring to first
     * request guarantees we only consult `window.__RUNTIME_CONFIG__`
     * on the client, after hydration, where it is defined.
     */
    private get baseUrl(): string {
        if (this._baseUrl === null) {
            this._baseUrl = getRuntimeConfig().apiUrl;
        }
        return this._baseUrl;
    }

    /**
     * Turn a plugin's API path into the absolute URL to request.
     *
     * Shared by `request` and `beacon` so a path a plugin passes to either
     * reaches the same endpoint. The path is resolved against the runtime
     * base URL with its leading slash removed, because `new URL` would
     * otherwise treat `/plugins/...` as relative to the origin and drop the
     * base URL's own path, such as `/api`.
     *
     * @param path - The API path the plugin passed, with or without a leading slash.
     * @param params - Query parameters to append, for a GET; omitted otherwise.
     * @returns The absolute URL as a string.
     */
    private resolveUrl(path: string, params?: Record<string, unknown>): string {
        const cleanPath = path.startsWith('/') ? path.slice(1) : path;
        const url = new URL(cleanPath, this.baseUrl.endsWith('/') ? this.baseUrl : `${this.baseUrl}/`);
        if (params) {
            Object.entries(params).forEach(([key, value]) => {
                url.searchParams.append(key, String(value));
            });
        }
        return url.toString();
    }

    /**
     * Internal request executor. Centralizes header construction,
     * error-message extraction, and JSON parsing so each public method is
     * a one-line delegation; the URL comes from `resolveUrl`.
     *
     * Body is conditionally serialized — GET/DELETE pass `undefined`
     * so the request remains body-less and `Content-Type` is omitted
     * entirely (set only when a body is present, so intermediaries
     * aren't misled). Query params apply only when supplied (GET's
     * only escape hatch into URL state). Responses are parsed
     * defensively: 204/205 and empty bodies return `undefined`,
     * non-JSON content-types return the raw text — endpoints that
     * declare `Promise<void>` no longer throw on success.
     *
     * @param method - HTTP method of the public method delegating here.
     * @param path - The API path the plugin passed.
     * @param body - Value sent as JSON; omitted for a request with no body.
     * @param params - Query parameters, for a GET.
     * @param signal - Ends the request when aborted; omitted for a request with no time limit.
     * @returns The parsed response body.
     */
    private async request<T>(
        method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
        path: string,
        body?: unknown,
        params?: Record<string, unknown>,
        signal?: AbortSignal
    ): Promise<T> {
        const url = this.resolveUrl(path, params);

        const init: RequestInit = {
            method,
            credentials: 'include',
            signal
        };
        if (body !== undefined) {
            init.headers = { 'Content-Type': 'application/json' };
            init.body = JSON.stringify(body);
        }

        const response = await fetch(url, init);

        if (!response.ok) {
            let errorMessage = response.statusText;
            try {
                const errorData = await response.json();
                if (errorData.error) {
                    errorMessage = errorData.error;
                }
            } catch {
                // JSON parse failure means the server didn't return a
                // structured error body — fall back to statusText.
            }
            throw new Error(`API request failed: ${errorMessage}`);
        }

        // 204 No Content / 205 Reset Content carry no body; calling
        // response.json() on them throws. Several DELETE endpoints
        // return 204 on success, so guard before parsing. Non-JSON
        // bodies fall through to text — callers that asked for void
        // get undefined, others get the raw payload.
        if (response.status === 204 || response.status === 205) {
            return undefined as T;
        }

        const contentType = response.headers.get('content-type')?.toLowerCase() ?? '';
        if (contentType.includes('application/json')) {
            return response.json() as Promise<T>;
        }

        const text = await response.text();
        return (text === '' ? undefined : text) as T;
    }

    /**
     * Read from the API, giving up after `GET_TIMEOUT_MS`, so a request that
     * hangs cannot stop a page that refreshes one read at a time.
     *
     * Only reads have a limit. Aborting a write does not stop the server from
     * finishing it, so reporting it as failed would invite a second one.
     *
     * @param path - The API path, with or without a leading slash.
     * @param params - Query parameters to append.
     * @returns The parsed response. Rejects when the limit passes.
     */
    async get<T = any>(path: string, params?: Record<string, any>): Promise<T> {
        return withRequestTimeout(GET_TIMEOUT_MS, signal =>
            this.request<T>('GET', path, undefined, params, signal)
        );
    }

    async post<T = any>(path: string, body?: any): Promise<T> {
        return this.request<T>('POST', path, body);
    }

    async put<T = any>(path: string, body?: any): Promise<T> {
        return this.request<T>('PUT', path, body);
    }

    async patch<T = any>(path: string, body?: any): Promise<T> {
        return this.request<T>('PATCH', path, body);
    }

    async delete<T = any>(path: string): Promise<T> {
        return this.request<T>('DELETE', path);
    }

    /**
     * Post an analytics event the browser finishes sending even if the page
     * closes or is backgrounded straight after, as when a visitor follows a
     * link into another app.
     *
     * Delegates to `sendJsonBeacon`, the helper core's own beacons use, so
     * plugins get the same delivery: `navigator.sendBeacon`, then a
     * `keepalive` fetch. Skipped during server rendering, where there is no
     * browser to hand the request to and the runtime base URL is not readable.
     *
     * Building the URL sits inside a catch as well, because a beacon must
     * never throw into the visitor's action. `resolveUrl` calls `new URL`,
     * which throws synchronously when the path or the runtime base URL will
     * not parse, and that throw would skip the rest of the click handler that
     * sent the event.
     *
     * @param path - The API path, in the form `post` takes.
     * @param body - The value sent as the JSON body.
     */
    beacon(path: string, body: unknown): void {
        if (typeof window !== 'undefined') {
            try {
                sendJsonBeacon(this.resolveUrl(path), body);
            } catch {
                // A URL that will not parse drops the event, never the interaction.
            }
        }
    }
}

/**
 * WebSocket client implementation for frontend plugins.
 *
 * Provides access to the shared Socket.IO connection for real-time event subscriptions.
 * Uses a getter to ensure we always return the current socket instance rather than
 * capturing it at construction time, which ensures plugins get the connected socket.
 *
 * Helper methods automatically prefix event names with the plugin ID to prevent
 * collisions between plugins while keeping plugin code clean and readable.
 */
class WebSocketClient implements IWebSocketClient {
    constructor(private pluginId: string) {}

    get socket() {
        return getSocket();
    }

    /**
     * Subscribe to a plugin-namespaced event.
     *
     * Automatically prefixes the event name with the plugin ID. For example,
     * if the plugin ID is 'whale-alerts' and event is 'large-transfer',
     * this will listen for 'whale-alerts:large-transfer'.
     *
     * @param event - Event name without plugin prefix
     * @param handler - Event handler function
     */
    on(event: string, handler: (...args: any[]) => void): void {
        const prefixedEvent = `${this.pluginId}:${event}`;
        this.socket.on(prefixedEvent, handler);
    }

    /**
     * Unsubscribe from a plugin-namespaced event.
     *
     * @param event - Event name without plugin prefix
     * @param handler - Event handler function to remove
     */
    off(event: string, handler: (...args: any[]) => void): void {
        const prefixedEvent = `${this.pluginId}:${event}`;
        this.socket.off(prefixedEvent, handler);
    }

    /**
     * Subscribe to a plugin-namespaced event that fires only once.
     *
     * @param event - Event name without plugin prefix
     * @param handler - Event handler function
     */
    once(event: string, handler: (...args: any[]) => void): void {
        const prefixedEvent = `${this.pluginId}:${event}`;
        this.socket.once(prefixedEvent, handler);
    }

    /**
     * Subscribe to a plugin room for real-time updates.
     *
     * Sends a 'subscribe' event with the room name and optional payload.
     * The room name is automatically prefixed with the plugin ID on the backend
     * to create the full room: 'plugin:{pluginId}:{roomName}'.
     *
     * @param roomName - The plugin-local room name to subscribe to
     * @param payload - Optional subscription parameters (e.g., filters, preferences)
     */
    subscribe(roomName: string, payload?: any): void {
        this.socket.emit('subscribe', this.pluginId, roomName, payload);
    }

    /**
     * Unsubscribe from a plugin room.
     *
     * Sends an 'unsubscribe' event with the room name and optional payload.
     * The room name is automatically prefixed with the plugin ID on the backend
     * to match the subscription behavior. This triggers any cleanup logic in
     * the plugin's backend unsubscribe handler.
     *
     * @param roomName - The plugin-local room name to unsubscribe from
     * @param payload - Optional unsubscription parameters
     */
    unsubscribe(roomName: string, payload?: any): void {
        this.socket.emit('unsubscribe', this.pluginId, roomName, payload);
    }

    /**
     * Subscribe to WebSocket connect events.
     *
     * Wrapper around socket.on('connect') for consistency with other helper methods.
     * Fires when the WebSocket connection is established or re-established.
     *
     * @param handler - Function to call on connection
     */
    onConnect(handler: () => void): void {
        this.socket.on('connect', handler);
    }

    /**
     * Unsubscribe from WebSocket connect events.
     *
     * @param handler - Function to remove from connect listeners
     */
    offConnect(handler: () => void): void {
        this.socket.off('connect', handler);
    }

    isConnected(): boolean {
        return getSocket().connected;
    }
}

/**
 * Hook providing user state to frontend plugins.
 *
 * Mirrors the backend authorization surface: `isLoggedIn` is the primary
 * gate (any authenticated Better Auth account), `isAdmin` is membership in
 * the `admin` group, `hasPrimaryWallet` is the single wallet check, and
 * `primaryWallet` is the proven primary address. A present `primaryWallet`
 * is always signature-verified — the wallet store only holds wallets proven
 * by signature — so there is no separate verified/unverified distinction.
 * Sourced from the Better Auth session (SSR-seeded via SessionProvider), not
 * the legacy UUID identity slice. `isAdmin` reads the same `groups` array
 * the backend `isAdmin(req)` predicate checks, so the two sides agree.
 *
 * @returns Plugin-safe user state: login and admin flags, primary-wallet flag + address
 */
function usePluginUser(): IPluginUserState {
    const { session, isLoggedIn, isPending } = useAuthSession();
    const primaryWallet = session?.user?.primaryWallet ?? null;

    return {
        userId: session?.user?.id ?? null,
        isLoggedIn,
        isAdmin: session?.user?.groups?.includes(ADMIN_GROUP_ID) ?? false,
        hasPrimaryWallet: primaryWallet !== null,
        primaryWallet,
        initialized: !isPending
    };
}

/**
 * React context for frontend plugin dependency injection.
 *
 * Provides a single source of truth for UI components, API client, and WebSocket
 * access that plugins can consume without importing from various app directories.
 */
const FrontendPluginContext = createContext<IFrontendPluginContext | null>(null);

/**
 * Provider component that makes plugin context available to all plugin components.
 *
 * Wraps plugin components with access to UI components, charts, API client, and
 * WebSocket utilities. This enables dependency injection similar to the backend
 * plugin system, preventing cross-workspace import issues.
 *
 * @param props - Component props
 * @param props.children - React children to wrap with plugin context
 * @returns Provider component with plugin context
 */
export function FrontendPluginContextProvider({ children }: { children: React.ReactNode }) {
    const context = useMemo<IFrontendPluginContext>(() => {
        const ui: IUIComponents = {
            Card,
            Panel,
            EmbeddedContent: LazyEmbeddedWidgetContent,
            FigureList,
            Badge,
            Skeleton,
            Spinner,
            IconSpriteScope,
            SpriteIcon,
            StatTile,
            StatGrid,
            Button,
            CopyButton,
            IconButton,
            Switch,
            SegmentedControl,
            // forwardRef gives Input a ForwardRefExoticComponent type whose static
            // `propTypes` field trips TypeScript's invariant check against the
            // narrowed IUIComponents.Input contract (native `value` is wider than
            // the contract's `string`). The runtime component accepts every prop
            // the contract advertises, so the cast is sound and contains a TS-only
            // metadata quirk without widening the published plugin contract.
            Input: Input as IUIComponents['Input'],
            Select,
            // forwardRef (like Input) gives Textarea a static `propTypes` field
            // that trips the invariant check against the narrowed contract; the
            // runtime component accepts every prop the contract advertises, so
            // the cast is sound.
            Textarea: Textarea as IUIComponents['Textarea'],
            Field,
            ClientTime,
            Tooltip,
            TronAddress,
            TronContractAddress,
            TronTransactionId,
            IconPickerModal,
            ConfirmDialog,
            AccountPicker,
            AddressSelector,
            Table,
            Thead,
            Tbody,
            Tr,
            Th,
            Td,
            Link: SiteLink,
            Pagination
        };

        const layout: ILayoutComponents = {
            Page,
            PageHeader,
            AdminPage,
            Stack,
            Grid,
            Section,
            SubMenu
        };

        const charts: IChartComponents = {
            LineChart,
            BarChart,
            PriceRail,
            Sparkline
        };

        const system: ISystemComponents = {
            SchedulerMonitor,
            CollectionBrowser,
            ClickHouseTableBrowser,
            SystemLogsMonitor,
            AiToolSchemaView,
            ContentTranslations,
            TranslationStatusBadges,
            PageBootstrapPanel
        };

        const api = new ApiClient();
        // Create a default websocket client with empty plugin ID for global context
        const websocket = new WebSocketClient('');

        return {
            pluginId: '',
            ui,
            layout,
            charts,
            system,
            api,
            websocket,
            useModal: useModalHook,
            useUser: usePluginUser,
            useSignInDialog,
            useToast: useToastHook,
            useFilePicker,
            useWidgetEmbedPicker,
            useImageGen,
            useTranslation: useCoreTranslation,
            useLocalizedHref,
            useNumberFormat
        };
    }, []);

    return (
        <FrontendPluginContext.Provider value={context}>
            {children}
        </FrontendPluginContext.Provider>
    );
}

/**
 * Hook to access the frontend plugin context.
 *
 * Plugins use this hook to get access to UI components, API client, charts,
 * and WebSocket utilities without importing from the frontend app directly.
 *
 * @returns Frontend plugin context with all injected dependencies
 * @throws Error if used outside of FrontendPluginContextProvider
 *
 * @example
 * ```typescript
 * function MyPluginComponent() {
 *     const { ui, api, websocket } = useFrontendPluginContext();
 *
 *     return <ui.Card>...</ui.Card>;
 * }
 * ```
 */
export function useFrontendPluginContext(): IFrontendPluginContext {
    const context = useContext(FrontendPluginContext);
    if (!context) {
        throw new Error('useFrontendPluginContext must be used within FrontendPluginContextProvider');
    }
    return context;
}

/**
 * Create a plugin-specific context with automatic event namespacing.
 *
 * This factory function creates a context tailored to a specific plugin,
 * ensuring all WebSocket events are automatically prefixed with the plugin ID.
 *
 * @param pluginId - Plugin identifier used for event namespacing
 * @returns Plugin-specific context with namespaced WebSocket client
 */
export function createPluginContext(pluginId: string): IFrontendPluginContext {
    const ui: IUIComponents = {
        Card,
        Panel,
        EmbeddedContent: LazyEmbeddedWidgetContent,
        FigureList,
        Badge,
        Skeleton,
        Spinner,
        IconSpriteScope,
        SpriteIcon,
        StatTile,
        StatGrid,
        Button,
        CopyButton,
        IconButton,
        Switch,
        SegmentedControl,
        // See FrontendPluginContextProvider above: forwardRef's static propTypes
        // trips the invariant check against the narrowed contract; the runtime
        // component is fully compatible, so the cast is sound.
        Input: Input as IUIComponents['Input'],
        Select,
        // forwardRef (like Input) trips the invariant check against the narrowed
        // contract; the runtime component is fully compatible, so the cast is sound.
        Textarea: Textarea as IUIComponents['Textarea'],
        Field,
        ClientTime,
        Tooltip,
        TronAddress,
        TronContractAddress,
        TronTransactionId,
        IconPickerModal,
        ConfirmDialog,
        AccountPicker,
        AddressSelector,
        Table,
        Thead,
        Tbody,
        Tr,
        Th,
        Td,
        Link: SiteLink,
        Pagination
    };

    const layout: ILayoutComponents = {
        Page,
        PageHeader,
        AdminPage,
        Stack,
        Grid,
        Section,
        SubMenu
    };

    const charts: IChartComponents = {
        LineChart,
        BarChart,
        PriceRail,
        Sparkline
    };

    const system: ISystemComponents = {
        SchedulerMonitor,
        CollectionBrowser,
        ClickHouseTableBrowser,
        SystemLogsMonitor,
        AiToolSchemaView,
        ContentTranslations,
        TranslationStatusBadges,
        PageBootstrapPanel
    };

    const api = new ApiClient();
    const websocket = new WebSocketClient(pluginId);

    return {
        pluginId,
        ui,
        layout,
        charts,
        system,
        api,
        websocket,
        useModal: useModalHook,
        useUser: usePluginUser,
        useSignInDialog,
        useToast: useToastHook,
        useFilePicker,
        useWidgetEmbedPicker,
        useImageGen,
        useTranslation: createTranslationHook(pluginId),
        useLocalizedHref,
        useNumberFormat
    };
}
