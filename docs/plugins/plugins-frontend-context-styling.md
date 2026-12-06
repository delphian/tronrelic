# Plugin Frontend Context — Styling and SSR

CSS Modules colocated with components, design tokens via `var(--*)`, and the SSR + Live Updates pattern that eliminates loading flash.

## Why CSS Modules for Plugins

Global classes collide across plugins and the core app. CSS Modules scope class names automatically, tree-shake unused styles, and give TypeScript-typed imports. Plugin styles never belong in `globals.scss` — keep them colocated with the component that uses them.

Use design tokens (`var(--color-border)`, `var(--card-padding-md)`) — never hardcoded colors, spacing, or sizes. Use container queries (`@container`), not viewport `@media`, so components adapt inside sidebars, modals, and slideouts.

## Pattern

Build structure from `context.layout` and `context.ui` rather than from raw `<div>` elements with inline styles or global classes. A public plugin page wraps its content in `layout.Page`, and an admin page uses `layout.AdminPage` (see [plugins-frontend-context-ui.md](./plugins-frontend-context-ui.md)). Add a colocated `Component.module.scss` only for what those components do not already cover:

```tsx
import styles from './MyPluginPage.module.scss';

export function MyPluginPage({ context }: { context: IFrontendPluginContext }) {
    const { layout, ui } = context;

    return (
        <layout.Page>
            <layout.PageHeader title="My Plugin" subtitle="Description" />
            <layout.Grid columns="responsive" gap="md">
                <ui.Card className={styles.highlight_card}>
                    <layout.Stack gap="sm">
                        <h3>Title</h3>
                        <p className="text-muted">Content</p>
                    </layout.Stack>
                </ui.Card>
            </layout.Grid>
        </layout.Page>
    );
}
```

```scss
/* MyPluginPage.module.scss */
.highlight_card {
    border: var(--border-width-thin) solid var(--color-primary);
    container-type: inline-size;
    container-name: highlight-card;
}
```

Multi-word identifiers use underscores (`styles.highlight_card`) so dot-notation works. See [ui-scss-modules.md](../frontend/ui/ui-scss-modules.md) for the token layer rule and naming, and [ui-responsive-design.md](../frontend/ui/ui-responsive-design.md) for container queries and importing the core breakpoints.

A plugin's UI can render in a full page, a card, a modal, or a slideout. Before shipping, check it at full page width, in a narrow slideout (about 45% of the window), in a modal, and below 768px.

## Status Colors and Brand-Tinted Overlays

Do not introduce a parallel status palette. Core publishes the canonical danger/success/warning/info families through semantic tokens; plugin status surfaces (alerts, badges, monitor cards) must reference them so they theme consistently. Hardcoding Tailwind palette numbers (`rgba(239, 68, 68, …)` for red, `rgba(34, 197, 94, …)` for green) creates a parallel design system that themes cannot reach.

| Need | Token | Companion alphas |
|------|-------|------------------|
| Brand accent | `--color-primary` | `--color-primary-alpha-10/15/18/30/38` |
| Success / online | `--color-success` | `--color-success-alpha-18/45`, `--color-success-text` |
| Warning / stale | `--color-warning` | `--color-warning-alpha-15/40`, `--color-warning-text` |
| Danger / failed | `--color-danger` | `--color-danger-alpha-18/50`, `--color-danger-text` |
| Secondary accent | `--color-secondary` | — |
| Focused input | — | `--input-border-focus`, `--input-shadow-focus` |

Use alpha companions for tinted overlays (card backgrounds, badge fills, border accents) and `-text` variants for readable text on those overlays.

```scss
/* CORRECT — uses core's danger family; themes propagate */
.warning_alert {
    background: var(--color-danger-alpha-18);
    border: var(--border-width-thin) solid var(--color-danger-alpha-50);
}

/* WRONG — parallel palette, frozen at default red */
.warning_alert {
    background: rgba(239, 68, 68, 0.1);
    border: var(--border-width-thin) solid rgba(239, 68, 68, 0.3);
}
```

For lighter/darker variants outside the published ladder, derive with `color-mix()`: `color-mix(in srgb, var(--color-primary) 70%, white)`. See [ui-design-token-layers.md](../frontend/ui/ui-design-token-layers.md#layer-2-composition-rules) for the complete rule set.

## SSR + Live Updates

Visible plugin UI must render fully on the server with real data, then hydrate for live updates. No loading spinner on initial paint.

`initialData` arrives via the page's `serverDataFetcher` (declared on `IPageConfig`) — the catch-all route awaits it server-side and passes it as a prop. See [plugins-seo-and-ssr.md](./plugins-seo-and-ssr.md) for the contract, the bazi-fortune reference example, and timezone/serialization pitfalls.

```typescript
'use client';
import { useState, useEffect } from 'react';

interface Props {
    initialData: MyData;
    context: IFrontendPluginContext;
}

export function MyPluginComponent({ initialData, context }: Props) {
    const { layout, ui, websocket } = context;
    const [data, setData] = useState(initialData);  // initialize from SSR

    useEffect(() => {
        const handler = (payload: MyData) => setData(payload);
        websocket.on('update', handler);
        return () => websocket.off('update', handler);
    }, [websocket]);

    return (
        <layout.Page>
            <layout.PageHeader title="My Plugin" />
            <ui.Card>
                {data.items.map(item => <p key={item.id}>{item.title}</p>)}
            </ui.Card>
        </layout.Page>
    );
}
```

Rules:

- `useState(initialData)` — never `useState(null)` with a loading fetch.
- WebSocket subscription in `useEffect` — runs after hydration, never during SSR.
- No spinner on initial render. Spinners are acceptable only for user-triggered actions, pagination, and search.

## Generated Registries for SSR

The build-time generator scans plugin directories and writes the registries core reads plugin components from. It emits a static import of each plugin's frontend entry, and one dynamic import per plugin for widget components, so a page loads only the plugins whose widgets it shows. Widgets loaded that way still render on the server. Export from standard locations:

| What | Location |
|------|----------|
| Pages and UI components | `src/frontend/` |
| Widget components | `src/frontend/widgets/index.ts` |

After adding components, regenerate:

```bash
npm run generate:plugins
```

## Migration From Direct Imports

If a legacy plugin imports from `apps/frontend` or `src/frontend/`:

1. Change the component signature to accept `{ context }: { context: IFrontendPluginContext }`.
2. Replace UI imports with `context.ui.*`, `context.layout.*`, `context.charts.*`.
3. Replace API imports with `context.api.get/post/put/patch/delete`.
4. Replace `getSocket()` with `context.websocket.on/subscribe`; pair every `subscribe` with an `unsubscribe` in the cleanup so server-side room state doesn't leak.
5. Replace inline styles or global classes with a colocated `.module.scss` file using design tokens.
6. Replace any frontend type imports with locally-defined interfaces.

## Troubleshooting

**`Module not found: Can't resolve '../../src/frontend/...'`** — Direct cross-workspace import. Replace with context injection.

**`Property 'ui' does not exist on type 'IFrontendPluginContext'`** — Import the type: `import type { IFrontendPluginContext } from '@/types';`.

**Component doesn't receive `context`** — The page must be registered via `definePlugin({ pages: [{ path, component }] })`. Direct exports won't get context wired.

## Further Reading

- [plugins-frontend-context.md](./plugins-frontend-context.md) — index
- [plugins-seo-and-ssr.md](./plugins-seo-and-ssr.md) — `serverDataFetcher` contract and SEO fields
- [ui-scss-modules.md](../frontend/ui/ui-scss-modules.md) — token layer rule, naming, container queries
- [react.md](../frontend/react/react.md) — SSR + Live Updates pattern in depth
