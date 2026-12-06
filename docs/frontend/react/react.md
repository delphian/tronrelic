# React Component Architecture

TronRelic combines Next.js 16 App Router, Redux, context-based DI, and Socket.IO for real-time blockchain UI. Architectural patterns here; component-specific guides live alongside in [`docs/frontend/react/`](.).

## Why This Matters

Skipping these patterns produces prop drilling, duplicated WebSocket logic, hydration errors, loading-flash on every page visit, and plugins that cannot extend the UI cleanly. Each rule below traces to a specific class of bug — follow them, link out for depth.

## SSR + Live Updates Pattern

**The foundational rule for every public-facing component.** Render fully on the server with real data, then hydrate for interactivity and live updates. No loading flash on initial render.

The server component fetches the data and passes it to the client component as a prop. The client component initializes its state from that prop, so its first render in the browser matches the HTML the server sent. It attaches its socket listener inside `useEffect`, which runs only after hydration, and removes the listener in the effect's cleanup.

The profile page is the working example in core. `app/[lang]/(site)/(core)/profile/page.tsx` fetches the account's wallets on the server and passes them through `ProfileView` to `modules/user/components/WalletManager/WalletManager.tsx`. Abridged:

```typescript
// app/[lang]/(site)/(core)/profile/page.tsx
/** Server component: fetches through the internal backend address and hands the result down. */
export default async function ProfilePage() {
    const apiUrl = getServerSideApiUrlWithPath();
    const [initialWallets, initialProgress] = await Promise.all([
        fetchInitialWallets(apiUrl),
        fetchInitialProgress(apiUrl)
    ]);
    return <ProfileView initialWallets={initialWallets} initialProgress={initialProgress} />;
}

// modules/user/components/WalletManager/WalletManager.tsx
'use client';
/** Client component: renders from the server's data at once, then follows live updates. */
export function WalletManager({ initialWallets, initialProgress }: IWalletManagerProps) {
    const [wallets, setWallets] = useState<ILinkedWallet[]>(initialWallets);
    const [progress, setProgress] = useState<IAccountIngestionProgress[]>(initialProgress);

    useEffect(() => {
        const socket = getSocket();
        const handler = (): void => { void refreshProgress(); };
        socket.on(HISTORY_STATS_EVENT, handler);
        return () => { socket.off(HISTORY_STATS_EVENT, handler); };
    }, [refreshProgress]);
    // ...
}
```

This event carries no payload, so the handler refetches. When an event carries the new data, pass it straight to the state setter. Plugin pages follow the same shape through the WebSocket client on their context; see [plugins-websocket-subscriptions.md](../../plugins/plugins-websocket-subscriptions.md).

### Critical Rules

| Rule | Correct | Wrong |
|------|---------|-------|
| Initialize state from props | `useState(initialData)` or hydrate Redux from prop | `useState([])` then fetch |
| No initial loading state | Render content immediately | "Loading…" spinner on mount |
| Fetch in server component | `async function Page()` fetching from `getServerSideApiUrlWithPath()` | `useEffect(() => fetch())` |
| Client receives data as prop | `<Component initialData={data} />` | Component fetches its own data |

Empty initial state breaks hydration: server HTML has content, client first render is empty, React refuses to attach. SSR-first keeps server and client output identical.

### When Loading States Are Appropriate

User-triggered actions (Save spinner), pagination/infinite scroll, search results, secondary/optional data. **Never** for initial page render or primary content.

### Redux + SSR

Redux state is empty during SSR — the store is created client-side in `providers.tsx`. Components reading from Redux must accept SSR data as a prop, dispatch it on mount, and fall back to the prop until Redux populates:

```typescript
useEffect(() => {
    if (initialData && !data) dispatch(setFeatureData(initialData));
}, [initialData, data, dispatch]);
const displayData = data ?? initialData;
```

Exception: `SessionProvider` is seeded with the SSR-resolved Better Auth session (`ssrSession`) in `providers.tsx`, so a logged-in visitor's auth state does not flash to signed-out. Mirror that pattern only when avoiding flash matters more than the added boot-time cost.

## Provider Composition

All providers compose in `src/frontend/app/providers.tsx`. Outer providers must be available to inner ones — Redux first so every component reaches the store; the session provider next so `useAuthSession` resolves everywhere, including inside toasts and modals; toast/modal after it so plugins can call `useToast`/`useModal`; plugin context before `PluginLoader` so plugins resolve their DI.

Actual order from `providers.tsx`:

```
<Provider store={store}>                ← Redux (no SSR identity preload)
 <LocalizationProvider>                 ← page language + catalog, SSR-seeded from ssrLocalization
  <ConsentProvider>                     ← cookie consent state, SSR-seeded from ssrConsent
   <SessionProvider>                    ← Better Auth session, SSR-seeded from ssrSession
    <ToastProvider>                     ← useToast()
     <ModalProvider>                    ← useModal()
      <FrontendPluginContextProvider>   ← plugin DI: UI, layout, api, charts, websocket
       <MenuIconSeedProvider>           ← server-rendered menu icons, wraps the viewports too
        <SocketBridge />                ← single Socket.IO client; resends subs on reconnect
        <CoreToastHandler />            ← global toasts pushed over the socket
        <NotificationHandler />         ← per-user notification toasts
        <PluginLoader />                ← runs after the session is resolved
        <PageViewTracker />
        <GoogleAdsTag />
        <MenuSeedProvider>{children}</MenuSeedProvider>
        <ConsentBanner />
        <ToastViewport />               ← draws the toasts; must stay below every provider
        <ModalViewport />               ← draws the dialogs; must stay below every provider
       </MenuIconSeedProvider>
      </FrontendPluginContextProvider>
     </ModalProvider>
    </ToastProvider>
   </SessionProvider>
  </ConsentProvider>
 </LocalizationProvider>
</Provider>
```

**Toast and modal markup is emitted by the two viewport components, not by their providers.** A React portal renders its children from the tree position of the component that created it, not from the DOM node it targets. When `ToastProvider` drew its own toasts, a toast body could only reach the providers above `ToastProvider`, so the whale-alert toast — which renders `TronAddress`, and `TronAddress` calls `useModal` — found no modal context and threw. Swapping the two providers only moves the failure to modal bodies calling `useToast`. Splitting each provider into a context holder and a `<ToastViewport />` / `<ModalViewport />` pair mounted at the bottom of the stack gives a toast or dialog body the same context an ordinary page component has. Keep both viewports inside every provider, and keep the session provider above them for the same reason: `TronAddress` also calls `useAuthSession` to decide whether to offer the admin-only tag editor.

All providers are `'use client'` — they manage runtime state. Each one's import path is at the top of `providers.tsx`.

`SessionProvider` imports directly (not via the `modules/user` barrel) — barrels pull component CSS into the layout bundle.

## Server vs Client Components

Default to server. Add `'use client'` only when the file uses hooks, browser APIs (`window`, `localStorage`), WebSocket, event handlers, Redux hooks, or `createPortal`.

**Project-specific gotcha — never mix `await` and hooks in one file.** Server-side `await` and React hooks cannot coexist:

```typescript
// ❌ Hooks fail in async server components
export default async function Page() {
    const data = await fetch('/api/data');
    const [state, setState] = useState(data); // ERROR
}

// ✅ Boundary at the file level — server fetches, client hooks
export default async function Page() {
    const data = await fetchData();
    return <ClientComponent initialData={data} />;
}
```

## Hydration Error Prevention

Hydration mismatch = server HTML differs from first client render. React aborts and re-renders. Two common causes:

- **Browser APIs during render** — `window`, `document`, `localStorage` are undefined on the server. Read them in `useEffect`, not the render body.
- **Timezone-sensitive dates** — `new Date().toLocaleString()` differs between server (UTC container) and client (local TZ). Use `<ClientTime>`.

Full rule set + `<ClientTime>` API: [ui-ssr-hydration.md](../ui/ui-ssr-hydration.md).

## Custom Hooks

Extract a hook when logic is reused, stateful logic is complex, side effects need cleanup, or testing benefits from isolation. Don't extract for single-use logic, pure transformations (use a function), or trivial computed values (use `useMemo` inline).

**Placement:** module-specific hooks in `modules/<name>/hooks/`; cross-cutting utilities in `lib/hooks/`. The legacy `features/<name>/hooks/` directory still holds hooks from before the modules convention — treat it as read-only and put new work in `modules/`.

**Live socket updates.** Core components listen through `getSocket()` from `lib/socketClient`. Add the listener inside `useEffect` and remove the same handler in the cleanup, as `WalletManager` does in the example above. When the events come from a core room the server has to be told to join, such as the transaction stream, request it with `useSocketSubscription(payload)` from `features/realtime`. That hook records the subscription in Redux so `SocketBridge` sends it, and sends it again after a reconnect. Memoize the payload object, because a new object on every render registers the subscription again. Pass `null` or `false` to turn it off.

**List every dependency** in `useEffect` / `useCallback` / `useMemo` arrays. Missing deps cause stale closures. Wrap unstable function deps in `useCallback`.

## Backend URLs and Configuration

Never read `process.env.*` in a component. A server component fetches from the backend through `getServerSideApiUrlWithPath()` in `lib/api-url`, which builds the internal `SITE_BACKEND` address, and reads the public `siteUrl` from `getServerConfig()`. Client code calls `getRuntimeConfig()`. Do not fetch from `getServerConfig().apiUrl` on the server: it is the public address, so the request leaves the container and comes back in through the public site. See [frontend-architecture-runtime-config.md](../frontend-architecture-runtime-config.md).

## Inline Scripts and the Content-Security-Policy

Every page carries a Content-Security-Policy whose `script-src` allows only scripts with a nonce generated fresh for that request. That stops a script injected into page markup from running. The middleware builds the policy in `lib/buildContentSecurityPolicy.ts` and passes the nonce to server rendering in the `CSP_NONCE_HEADER` request header. The policy is enforced: the browser blocks a script that does not carry the nonce and logs the violation in the console.

Next.js stamps the nonce on its own scripts. A script you write inline must carry it too: in a server component, read `(await headers()).get(CSP_NONCE_HEADER)` and pass it as `nonce={nonce}`, as the root layout does for `window.__RUNTIME_CONFIG__`. A script a plugin or module contributes through the `ssr.headFragments` hook gets the nonce from the layout automatically. JSON-LD blocks (`type="application/ld+json"`) are data, not code, so they need no nonce.

Write the content of any inline JSON block, a JSON-LD block included, with `serializeInlineJson(value)` from `@/types` and never with `JSON.stringify` alone. Stored text containing `</script>` would otherwise end the element early and let what follows run as markup. A plugin imports the same function from `@delphian/tronrelic-types`.

Two things outside the application can be blocked by the policy. Cloudflare's Email Address Obfuscation adds a script without a nonce to any page that holds an email address, so that feature must stay off for the zone. Markup an admin puts in a raw HTML widget cannot run script either, whether as a `<script>` element or as an event handler attribute.

Never use an inline event handler attribute such as `onclick="..."` in markup that reaches the browser as HTML. A nonce cannot cover it, so the policy blocks it.

## Pre-Ship Checklist

- [ ] Server component fetches initial data from `getServerSideApiUrlWithPath()`; client receives it as prop
- [ ] `useState`/Redux initialized from prop; no initial loading state on primary content
- [ ] Socket listeners attached in `useEffect` after hydration and removed in its cleanup; any `useSocketSubscription` payload memoized
- [ ] `'use client'` only when file needs hooks/browser/WebSocket/events/Redux/portals
- [ ] No `window`/`document` in render body — only in `useEffect`
- [ ] Dates rendered via `<ClientTime>`, not `toLocaleString`
- [ ] `process.env.*` never read directly — `lib/api-url` and `getServerConfig()` on the server, `getRuntimeConfig()` in the client
- [ ] Any inline executable `<script>` carries the request's CSP nonce
- [ ] New hooks live in `modules/<name>/hooks/` or `lib/hooks/`, not `features/`
- [ ] All `useEffect`/`useCallback`/`useMemo` dependencies listed; cleanup returned where needed
- [ ] Plugin components consume `IFrontendPluginContext` (no cross-workspace imports)

## Component Documentation

- [component-icon-picker-modal.md](./component-icon-picker-modal.md) — IconPickerModal + ModalProvider integration
- [component-scheduler-monitor.md](./component-scheduler-monitor.md) — SchedulerMonitor admin panel
- [component-panel.md](./component-panel.md) — Panel, one titled section of a data page as a single card
- [component-figure-list.md](./component-figure-list.md) — FigureList, many figures as label-and-value rows, and when to choose it over StatTile
- [component-price-rail.md](./component-price-rail.md) — PriceRail, listed and observed values on one scale

## Further Reading

- [frontend.md](../frontend.md) — Frontend overview and module organization
- [frontend-architecture.md](../frontend-architecture.md) — File layout, env config, runtime contexts
- [ui.md](../ui/ui.md) — Design tokens, SCSS Modules, layout primitives
- [ui-ssr-hydration.md](../ui/ui-ssr-hydration.md) — `<ClientTime>` and hydration safety
- [plugins-frontend-context.md](../../plugins/plugins-frontend-context.md) — Plugin DI: UI, API, charts, websocket
- [documentation.md](../../documentation.md) — Documentation writing standards
