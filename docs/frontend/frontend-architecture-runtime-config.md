# Frontend Runtime Configuration

How frontend code finds the backend and the site's public URLs, both during server rendering and in the browser, without breaking the universal Docker image.

## Why This Matters

The frontend runs in two places that reach the backend by different addresses. Server rendering happens inside the frontend container, which reaches the backend over Docker's internal network at `http://backend:4000`. The browser runs outside Docker and can only reach public URLs such as `https://tronrelic.com`. A server-side fetch to the public URL leaves the container and comes back in through the public site, which has failed certificate validation and returned 502 errors in production. A browser request to the internal hostname fails its DNS lookup or is blocked by CORS. Mixing the two up has caused production outages.

`NEXT_PUBLIC_*` variables make this worse, because Next.js writes their values into the bundle at *build time*. A single Docker image meant to run on any domain — staging, production, short-lived PR previews — cannot do that if a URL is baked in at build. Forbidding `NEXT_PUBLIC_*` is what makes the universal image possible.

## The Three Helpers

Choose by where the code runs and what it needs. All three live in `src/frontend/lib/`. There is no `@/lib` path alias, so import them by relative path.

| Need | Server: server components, `generateMetadata`, route handlers, server actions | Browser: `'use client'` code |
|------|------|------|
| Fetch from the backend | `getServerSideApiUrlWithPath()` from `api-url.ts`, which returns `http://backend:4000/api` in Docker | `getRuntimeConfig().apiUrl`, or the relative path `/api` |
| Public site URL, socket URL, chain parameters | `await getServerConfig()` from `serverConfig.ts` | `getRuntimeConfig()` from `runtimeConfig.ts` |

`getServerSideApiUrlWithPath()` builds its address from `SITE_BACKEND`. `getServerSideApiUrl()` in the same file returns the address without the `/api` suffix.

`getServerConfig()` is asynchronous. It fetches the backend's `/api/config/public` once and caches the result for the life of the container. The result includes `apiUrl`, but that is `siteUrl` plus `/api`, the **public** address. It exists so server rendering can hand it to the browser, so never fetch through it on the server.

`getRuntimeConfig()` is synchronous. It reads the copy of that configuration that server rendering injects into the page as `window.__RUNTIME_CONFIG__`, so the values reach the browser when the page loads rather than at build time. See [system-runtime-config.md](../system/system-runtime-config.md) for how the injection works.

The shared axios client `apiClient` in `lib/api.ts` already makes this choice for you: it uses the internal address on the server and the relative `/api` path in the browser.

Outside these helpers, never read `process.env.*`, and never use a `NEXT_PUBLIC_*` variable.

## Environment Variables

| Variable | Read by | Purpose | Example |
|----------|---------|---------|---------|
| `SITE_BACKEND` | Frontend, through `api-url.ts` | Backend address for server-side fetches | `http://backend:4000` (Docker), `http://localhost:4000` (local) |
| `SITE_URL` | Backend | Public site URL, served to the frontend as `siteUrl` | `https://tronrelic.com` |
| `SITE_WS` | Backend | Address the browser opens its WebSocket to, served as `socketUrl` | `https://tronrelic.com`, or `http://localhost:4000` locally |

`SITE_BACKEND` is required: `getServerSideApiUrl()` throws on the first server-side fetch if it is unset. `SITE_URL` and `SITE_WS` only seed the backend's stored configuration the first time it boots, and changing them afterwards does nothing. `siteUrl` is edited from `/system` instead. The frontend also reads `SITE_URL` as a fallback when the backend cannot be reached.

There are no `NEXT_PUBLIC_*` variables in production code, by design.

## Usage Patterns

**Server-side fetch** (abridged from `modules/consent/lib/fetchConsentConfig.ts`):

```typescript
import { getServerSideApiUrl } from '../../../lib/api-url';

/** Reads the consent settings over Docker's internal network, falling back when the backend is unreachable. */
export async function fetchConsentConfig(): Promise<IConsentPublicConfig> {
    let config = FAIL_CLOSED_CONSENT_CONFIG;
    try {
        const response = await fetch(`${getServerSideApiUrl()}/api/consent/config`, {
            next: { revalidate: 60 },
            signal: AbortSignal.timeout(3000)
        });
        if (response.ok) {
            config = await response.json();
        }
    } catch (error) {
        console.error('Error fetching consent config:', error);
    }
    return config;
}
```

**WebSocket in the browser.** Do not open a connection of your own. Call `getSocket()` from `lib/socketClient.ts`, which returns the one shared connection and builds it from `getRuntimeConfig().socketUrl`:

```typescript
const socket = getSocket();
```

**`generateMetadata`:**

```typescript
/** Gives Next.js the public base URL so relative metadata links resolve to the live domain. */
export async function generateMetadata(): Promise<Metadata> {
    const { siteUrl } = await getServerConfig();
    return { metadataBase: new URL(siteUrl) };
}
```

## Anti-Patterns

```typescript
// Direct process.env — NEXT_PUBLIC_* is baked in at build and breaks the universal image
const apiUrl = process.env.NEXT_PUBLIC_API_URL;

// Public address in a server-side fetch — leaves the container and returns through the public site.
// A hardcoded 'https://tronrelic.com/api' is the same mistake.
const { apiUrl } = await getServerConfig();
const data = await fetch(`${apiUrl}/markets`);

// Internal Docker hostname in the browser — the browser cannot resolve "backend"
const socket = io('http://backend:4000');
```

## Troubleshooting

| Symptom | Likely Cause | Fix |
|---------|--------------|-----|
| 502 or certificate error during server rendering in production | Server code fetching a public URL, including `getServerConfig().apiUrl` | Switch to `getServerSideApiUrlWithPath()` |
| CORS or DNS error in the browser | Client code using the internal Docker hostname | Switch to `getRuntimeConfig().apiUrl` or the relative `/api` path |
| WebSocket fails to connect | Hardcoded socket URL | Use `getSocket()` from `lib/socketClient.ts`, which reads `getRuntimeConfig().socketUrl` |
| Backend URL works in development, breaks in production | `NEXT_PUBLIC_*` baked into the build | Remove the variable and route through the helpers above |

To check which side a failing request runs on, log `typeof window` (`'undefined'` on the server, `'object'` in the browser) and the resolved URL just before the request.

## Related

- [frontend-architecture.md](./frontend-architecture.md) — Index and overview
- [frontend-architecture-modules.md](./frontend-architecture-modules.md) — Module structure and imports
- [system-runtime-config.md](../system/system-runtime-config.md) — How server rendering injects configuration into `window.__RUNTIME_CONFIG__`
- [environment.md](../environment.md) — Authoritative environment variable inventory and non-obvious behaviors
