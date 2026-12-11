# Plugin System Overview

A plugin is a self-contained feature that brings its own blockchain observers, REST routes, pages, widgets, real-time subscriptions, and shared services — without modifying the platform core.

## Why This Matters

A plugin fails in isolation, depends on interfaces rather than concrete classes, and registers everything it adds at runtime. Those three properties let features such as whale alerts and delegation tracking change without anyone rewriting shared infrastructure, and let an operator turn a feature off without restarting the application.

## Plugins Couple Only Through Published Contracts

A plugin may depend on core, or on another plugin, **only** through that component's published and versioned types package — `@delphian/tronrelic-types` for core, or `@delphian/trp-<name>-types` for a plugin. The dependency must be declared in the plugin's own `package.json`. Import another plugin's package with `import type` only, so the coupling exists at compile time and adds nothing at runtime. Core's package also carries runtime code, such as `definePlugin`, so a plugin may import values from it, and the plugin declares it as a peer dependency so that it runs core's own copy. See [plugins-service-registry.md](./plugins-service-registry.md#core-is-a-peer-dependency) for which `package.json` field each of the two packages goes in.

The plugins share one repository during development, which makes them easier to work on together. That does not give a plugin permission to depend on another plugin's code. Importing another plugin's source or types because the two directories sit side by side is a bug even when it compiles here, because it breaks as soon as that plugin is installed on its own. To check your work, ask whether the plugin would still build if it had only the dependencies it declares. If it would not, the plugin is wrong.

**Never edit the `version` field of a types package by hand.** Continuous integration bumps it on every push to `main`, so a bump made in a feature branch only causes merge conflicts. If your working tree already carries one, restore `package.json` and its lockfile from `main` before committing. See [plugins-service-registry.md](./plugins-service-registry.md#never-edit-the-version-field-by-hand) for why.

## Plugin Lifecycle

A plugin moves through five states, all controlled from `/system/plugins` without restarting the application.

1. **Discovered** — found in `src/plugins/` and registered, but not yet installed or enabled
2. **Installed** — `install()` has run to create database indexes and seed default values
3. **Enabled** — `enable()` and then `init()` have run to register observers, routes, and services
4. **Disabled** — `disable()` has run to stop background work, leaving stored data in place
5. **Uninstalled** — `uninstall()` has run to clean up everything persistent

A plugin loads at runtime only when it is both installed **and** enabled. See [plugins-system-architecture.md](./plugins-system-architecture.md) for the package layout, the manifest that describes a plugin to the loader, runtime startup, hot reload, and the admin interface.

## What a Plugin Can Extend

**Blockchain transaction processing.** Subscribe to TRON contract types such as `TransferContract` or `DelegateResourceContract` by extending the injected `BaseObserver` class. Your observer inherits queue management, protection against overflow, and error isolation, so a failure inside it can never block blockchain sync. See [plugins-blockchain-observers.md](./plugins-blockchain-observers.md).

**Frontend UI.** Register menu entries, whole pages, and widgets that render into zones on existing pages. Components receive `IFrontendPluginContext`, which supplies UI building blocks, charts, an API client, and a WebSocket client, so no plugin needs to import across workspace boundaries. All plugin UI must follow [SSR + Live Updates](../frontend/react/react.md#ssr--live-updates-pattern). Declare pages without their components in `src/frontend/pages.ts`, which the server reads, and attach the components in `frontend.ts`, which only the browser reads; a component reachable from `pages.ts` ships to every visitor. See [plugins-page-registration.md](./plugins-page-registration.md), [plugins-widget-zones.md](./plugins-widget-zones.md), [plugins-frontend-context.md](./plugins-frontend-context.md), and [plugins-seo-and-ssr.md](./plugins-seo-and-ssr.md).

**REST API routes.** Endpoints mount under `/api/plugins/<plugin-id>/` using request and response objects that are independent of any web framework. Any route beneath `/api/plugins/<plugin-id>/system/**` automatically receives the `requireAdmin` middleware. See [plugins-api-registration.md](./plugins-api-registration.md).

**Database storage.** Each plugin gets its own area of MongoDB through `IDatabaseService`, with every collection name automatically prefixed `plugin_<id>_`. Create indexes in `install()` and load configuration in `init()`. See [system-database.md](../system/system-database.md#plugins).

**Content.** A content type — an item the platform stores and publishes, such as a post, article, or draft — must be managed content. Implement `IManagedContentType`, register it with `IContentService.registerType` during `init()`, call the returned disposer in `disable()`, and send every create, read, update, delete, and restore through `IContentService`. Do not implement `ICurationType` for a content type, and do not build translation storage or a translation editor of your own. See [system-content.md](../system/system-content.md) for the contract and for making content translatable.

**Real-time WebSocket events.** Define custom subscriptions through a manager that automatically prefixes room and event names with the plugin id, so two plugins can never collide. Handlers may validate an incoming payload and reject it. See [plugins-websocket-subscriptions.md](./plugins-websocket-subscriptions.md).

**Sharing services with other components.** The service registry (`context.services`) lets a plugin publish a named service that other plugins and modules can find at runtime. Providers register during `init()` and unregister during `disable()`. Consumers either call `get()` for a one-off lookup or `watch()` to keep following a service as it comes and goes. This is what allows a feature that offers shared capabilities to remain a plugin, as long as the application still works without it.

**A plugin publishes exactly one registry name.** Where the plugin covers several topics, the object behind that name exposes accessor methods, and each accessor returns a smaller service covering one topic. See [plugins-service-registry.md](./plugins-service-registry.md).

**Contributing into core execution.** Hooks work in the opposite direction from the service registry. The registry lets a plugin publish a capability that other code calls. The hook system (`context.hooks`) lets a plugin add code into core's own execution, at named points that core declares, such as injecting markup into the HTML `<head>` or acting during the request lifecycle. Handlers register against descriptors from the central `HOOKS` registry rather than string literals, are removed automatically when the plugin is disabled, and appear on the `/system/hooks` timeline so operators can see which plugin is changing what. See [system-hooks.md](../system/system-hooks.md) for the contract, the four styles of hook, and the rules that keep one failing handler from taking down the others.

**AI tools.** Register an `IAiTool` on the AI tool registry to expose an action a model can invoke, such as looking up a transaction or posting to a channel. Tools are independent of any AI vendor, and every tool must declare its capability class and meet the platform's accountability and security requirements. To check whether any AI provider is available, ask the core `'ai-providers'` registry, never a specific provider's service name. See [system-ai-tools.md](../system/system-ai-tools.md).

**File picker.** Call `context.useFilePicker().pick()` to let a user upload a file or choose one already uploaded. Whichever files-provider plugin is enabled supplies the picker, so it can be absent: when `isAvailable` is `false`, hide the control. See [plugins-frontend-context.md](./plugins-frontend-context.md#file-picker-contextusefilepicker).

## Quick Reference

The reference implementation is `src/plugins/trp-ai-assistant/`, which exercises the lifecycle hooks, scheduled jobs, publishing to the service registry, admin routes, and server-rendered pages. For a walkthrough of building a new plugin, see [plugins-system-architecture.md → Adding or updating a plugin](./plugins-system-architecture.md#adding-or-updating-a-plugin).

### Common Pattern: Backend Plugin Init

Wire up observers and publish services inside `init()`, using only the injected `IPluginContext`:

```typescript
export const myPluginBackendPlugin = definePlugin({
    manifest: myManifest,
    init: async (context: IPluginContext) => {
        createMyObserver(
            context.BaseObserver,
            context.observerRegistry,
            context.websocket,
            context.logger
        );
    }
});
```

For the complete walkthrough including the observer factory, see [plugins-system-architecture.md → Backend implementation pattern](./plugins-system-architecture.md#backend-implementation-pattern). For page patterns that satisfy SSR + Live Updates, see [plugins-frontend-context.md](./plugins-frontend-context.md) and [react.md](../frontend/react/react.md#ssr--live-updates-pattern).

## Further Reading

**Detail documents:**

- [plugins-catalog.md](./plugins-catalog.md) — index of every installed plugin and each market integration
- [plugins-system-architecture.md](./plugins-system-architecture.md) — package layout, manifests, lifecycle hooks, runtime flow, admin interface
- [plugins-blockchain-observers.md](./plugins-blockchain-observers.md) — the observer pattern, transaction processing, subscriptions
- [plugins-page-registration.md](./plugins-page-registration.md) — gateway to menu entries, pages, and admin pages, linking to a detail document for each
- [plugins-seo-and-ssr.md](./plugins-seo-and-ssr.md) — search engine metadata fields and `serverDataFetcher`
- [plugins-widget-zones.md](./plugins-widget-zones.md) — the catalog of widget zones and how server-rendered data reaches them, linking to widget registration and widget SSR
- [plugins-frontend-context.md](./plugins-frontend-context.md) — the shape of `IFrontendPluginContext`, linking to its UI, API client, WebSocket, and styling detail documents
- [plugins-api-registration.md](./plugins-api-registration.md) — REST routes, middleware, admin endpoints
- [plugins-websocket-subscriptions.md](./plugins-websocket-subscriptions.md) — real-time subscriptions, rooms, event namespacing
- [plugins-service-registry.md](./plugins-service-registry.md) — sharing services between components, and the types-only package that carries a plugin's contract

**Related topics:**

- [Frontend Architecture](../frontend/frontend.md) — frontend system overview and patterns
- [Chain Parameters](../tron/tron-chain-parameters.md) — the blockchain data observers use for enrichment
- [Menu Module README](../../src/backend/modules/menu/README.md) — the backend service that manages plugin navigation entries
