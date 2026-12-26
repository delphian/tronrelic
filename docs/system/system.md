# System Architecture Overview

These documents cover the **backend** — everything under `src/backend/`. For the frontend, see [docs/frontend/frontend.md](../frontend/frontend.md).

The system layer runs the data pipelines every TronRelic feature depends on: pulling blocks from the TRON blockchain, scheduling recurring jobs, notifying the components that react to new transactions, collecting real-time metrics, and serving runtime configuration.

## Why This Matters

If the system layer stalls, transactions stop being indexed, market prices go stale, and observers stop receiving transactions. Use this page to find the right detail document, then read that document before changing the subsystem. Each component below gets one row, and the document linked from that row is the canonical reference.

## Terms Used Below

A few names recur throughout the table and are worth defining once.

An **observer** is a component that subscribes to particular TRON contract types and runs when a matching transaction arrives during blockchain sync. A component **publishes a service** when it registers itself in the service registry under a quoted name such as `'accounts'`, which lets other modules and plugins find it at runtime without importing it directly. A **hook seam** is a named point in core's own execution where a plugin or module can contribute behaviour, such as injecting markup into the HTML `<head>` during server-side rendering. **Admin-gated** means the endpoint or page requires the `ADMIN_API_TOKEN` credential.

## Components

| Component | Purpose | Canonical docs |
|---|---|---|
| Runtime Configuration | Lets one Docker image serve any domain. The `siteUrl` value lives in MongoDB, and server-side rendering injects it into the page as `window.__RUNTIME_CONFIG__`. No `NEXT_PUBLIC_*` variables are used. | [system-runtime-config.md](./system-runtime-config.md) |
| Backend Modules | Core infrastructure that cannot be switched off, built on a two-phase `init()` then `run()` lifecycle with typed dependency injection. Any failure stops startup. | [modules.md](./modules/modules.md), [modules-architecture.md](./modules/modules-architecture.md), [modules-creating.md](./modules/modules-creating.md) |
| Database Access | All database reads and writes go through `IDatabaseService`, which offers three levels of access and automatically prefixes plugin collections with `plugin_<id>_*`. Importing Mongoose directly is prohibited. | [system-database.md](./system-database.md) |
| Blockchain Sync | Pulls blocks from TronGrid and enriches each transaction, then `BlockEmitter` commits them at the chain's own cadence, so storage, observers, and `block:new` all report the same height. Event observers receive decoded logs by signature. | [system-blockchain-sync-architecture.md](./system-blockchain-sync-architecture.md), [system-blockchain-contract-events.md](./system-blockchain-contract-events.md) |
| Scheduler | Runs every recurring job, core's and each module's, toggled at runtime on `/system/scheduler`. `blockchain:sync`, `chain-parameters:fetch`, and `usdt-parameters:fetch` are critical, and `blockchain:sync` must change together with the sync lock's TTL. `ENABLE_SCHEDULER=false` disables all jobs. | [system-scheduler-operations.md](./system-scheduler-operations.md) |
| Monitoring API | Admin-gated endpoints reporting sync status, controlling the scheduler, checking health, and diagnosing WebSocket connections. | [system-api.md](./system-api.md) |
| Dashboard | The tabbed `/system` interface built over the monitoring API. Requires `ADMIN_API_TOKEN`. | [system-dashboard.md](./system-dashboard.md) |
| Auth & Authorization | Better Auth serves `/api/auth/*`. Each request resolves its session once into `req.authSession`, and routes are gated with the predicates `isLoggedIn`, `isInGroup`, and `isAdmin`. | [system-auth.md](./system-auth.md) |
| Identity | Owns Better Auth, user groups, wallets proven by signature, the account directory, per-user settings, and the OAuth 2.1 server that MCP clients sign in through. Admin page `/system/users`. Publishes `'accounts'`, `'wallets'`, `'user-groups'`, and `'user-settings'`. | [Identity README](../../src/backend/modules/identity/README.md) |
| Menu | Holds navigation entries contributed by core and by plugins, supporting both database-backed and memory-only entries, grouping by namespace, and live `menu:update` events. | [Menu README](../../src/backend/modules/menu/README.md) |
| Widgets | Manages zones, placements, and widget-type registration behind the `'widgets'` service (`IWidgetsService`), with an admin interface at `/system/widgets`. | [Widgets README](../../src/backend/modules/widgets/README.md), [system-api-widgets.md](./system-api-widgets.md) |
| Migrations | Discovers schema migrations automatically, orders them by their declared dependencies, wraps each in a transaction, and records what ran. | [system-database-migrations.md](./system-database-migrations.md) |
| Pages | A markdown content management system behind `IPageService`. Stores pages as managed content (`core:page`) and owns the page structure that sets breadcrumbs. Admin page `/system/pages`. Publishes `'page-bootstrap'`, through which other components offer default pages. | [Pages README](../../src/backend/modules/pages/README.md) |
| Markdown | The one markdown-to-HTML pipeline: GitHub Flavored Markdown, then `rehype-sanitize`. Every surface that injects rendered markdown goes through it, so all of them sanitize the same way. Publishes `'markdown'`. | [Markdown README](../../src/backend/modules/markdown/README.md) |
| Tools | TRON calculators under `/api/tools/*`, covering addresses, energy, staking, signatures, token approvals, and timestamps, plus a counterparty check that grades an address before a payment and a check of the fees a wallet burned. | [Tools README](../../src/backend/modules/tools/README.md) |
| Traffic | Records visits in the ClickHouse `traffic_events` table, classified by bot likelihood, geography, and source app, with IP addresses stored only as hashes. Admin page `/system/traffic`. Publishes `'traffic-goals'` for reporting visitor goals. | [Traffic README](../../src/backend/modules/traffic/README.md) |
| ClickHouse Accounts | Creates ClickHouse users whose limits the server enforces, such as the AI agent's read-only account, tuned on the ClickHouse tab of `/system/system`. Publishes `'clickhouse-accounts'`, whose `reader(id)` returns a connection bound to one account. | [ClickHouse Accounts README](../../src/backend/modules/clickhouse-accounts/README.md) |
| Account History | Backfills an account's history from TronGrid on demand and then keeps it current, storing results plus balance and resource snapshots in ClickHouse. Publishes `'account-history'`. | [Account History README](../../src/backend/modules/account-history/README.md) |
| Providers | The registry, runtime configuration, and clients for external data vendors such as TronScan, CoinGecko, GeckoTerminal, and TronGrid. Consumers ask it for vendors by capability. Configured on `/system/system` → Configuration. | [Providers README](../../src/backend/modules/providers/README.md) |
| Price History | Keeps a local daily USD price series for TRX and TRC20 tokens in ClickHouse, routed across the configured price vendors in an operator-set order per asset class. Publishes `'price-history'`. | [Price History README](../../src/backend/modules/price-history/README.md) |
| Valuation | Builds a per-user portfolio from local data alone: net worth, holdings, and profit and loss calculated first-in-first-out, with transfers between a user's own wallets netted out. Publishes `'valuation'`. | [Valuation README](../../src/backend/modules/valuation/README.md) |
| Address Tags | The single authority for text tags on TRON addresses, with per-tag provenance and an admin-only, append-only ledger of why tags changed. Ingests OFAC (`ofac:sdn`) and Tether freeze (`usdt:frozen`) lists, and exchange, bridge, and DEX names. Admin page `/system/address-tags`. Publishes `'address-tags'`. | [Address Tags README](../../src/backend/modules/address-tags/README.md) |
| Address Explorer | Serves the signed-in `/a/<address>` page that every `TronAddress` chip links to, summarizing any address's activity from ClickHouse chain data, with reads counted against each visitor's own hourly quota. | [Address Explorer README](../../src/backend/modules/address-explorer/README.md) |
| Localization | Serves pages in languages other than English at `/<code>/...` once a language is enabled and a route published on `/system/localization`. Components render text through `t(key, englishText)`. Publishes `'localization'`. | [Localization README](../../src/backend/modules/localization/README.md) |
| Consent | Cookie consent for visitors in the EEA, the UK, and Switzerland, switched on at `/system/consent`. The shared rule `resolveConsentState` in `@/types` decides whether a request may set the analytics cookie and load the Google Ads tag. Publishes `'consent'`. | [Consent README](../../src/backend/modules/consent/README.md) |
| Sanctions | Decides whether a request comes from a country or region under US sanctions, through the shared rule `resolveSanctionsState` in `@/types`, and logs matches. Blocks nothing itself and ships switched off. Admin page `/system/sanctions`. Publishes `'sanctions'`. | [Sanctions README](../../src/backend/modules/sanctions/README.md) |
| Hooks | The typed seams where plugins contribute into core execution, in four styles (observer, series, waterfall, and bail), with a timeline at `/system/hooks` showing what is registered. | [system-hooks.md](./system-hooks.md) |
| AI Tools | The contract, capability classes, and accountability and security rules for tools an AI model can invoke. Independent of any particular AI vendor. | [system-ai-tools.md](./system-ai-tools.md), [AI Tools README](../../src/backend/modules/ai-tools/README.md) |
| MCP | The Model Context Protocol endpoint at `/mcp`. Anonymous callers get the `public` tools, and signed-in members get the tools an admin grants their user groups on `/system/mcp`. | [MCP README](../../src/backend/modules/mcp/README.md) |
| Content Types | The central registry describing content owned by each provider, mapping an `IContentType` to a generic descriptor. Publishes `'content-types'`. | [system-content-types.md](./system-content-types.md) |
| Managed Content | The core service every read and write of managed content passes through. It runs the `content.before*` veto hooks, holds non-curator changes for review, serves visitors the last approved version, and translates types that opt in. Publishes `'content'`. | [system-content.md](./system-content.md), [system-content-translations.md](./system-content-translations.md) |
| Content Routing | Routes a piece of content to a list of recipients, giving curation, notifications, and syndication one shared delivery path. | [system-content-routing.md](./system-content-routing.md) |
| Curation | A single queue at `/system/curation` holding actions that need a human to approve them, including a `curationTypeId` binding that AI tools cannot forge. | [system-curation.md](./system-curation.md), [Curation README](../../src/backend/modules/curation/README.md) |
| Notifications | Dispatches by content reference and category: works out the audience, routes to channels that can carry the message, honours per-user opt-outs, and records an audit trail. | [system-notifications.md](./system-notifications.md), [Notifications README](../../src/backend/modules/notifications/README.md) |
| Syndication | Durable publishing to external destinations. Writes go to an outbox in the same transaction as the change, a relay retries them, duplicate sends are suppressed, and permanent failures land in a dead-letter store. | [system-syndication.md](./system-syndication.md), [Syndication README](../../src/backend/modules/syndication/README.md) |
| Logging | Pino for structured logging, persisted to MongoDB so past logs stay queryable. | [system-logging.md](./system-logging.md), [Logs README](../../src/backend/modules/logs/README.md) |
| Testing | Vitest plus shared Mongoose mocks providing in-memory collections, chainable queries, and spies. | [system-testing.md](./system-testing.md) |

## Operations Quick Start

The fastest way to check blockchain status, scheduler jobs, and queue depth is the `/system` dashboard, which authenticates with `ADMIN_API_TOKEN`. The equivalent endpoints for scripting are documented in [system-api.md](./system-api.md). Runbooks for the common failures — sync stalled, jobs not firing, queue filling up — are in [system-scheduler-operations.md](./system-scheduler-operations.md).

## Detail Documents

These documents are not owned by any single component row above.

| Document | Covers |
|---|---|
| [system-api-overview.md](./system-api-overview.md) | The `/health/*` probes for database, ClickHouse, Redis, server, and infrastructure, plus `/config` and `/config/system` |
| [system-api-blockchain.md](./system-api-blockchain.md) | Blockchain sync status, metrics, and triggering a sync by hand |
| [system-api-scheduler.md](./system-api-scheduler.md) | Scheduler status, health, and updating a job with `PATCH` |
| [system-api-logs.md](./system-api-logs.md) | Querying, resolving, and deleting system log entries |
| [system-api-websockets.md](./system-api-websockets.md) | WebSocket metrics for administrators, and the catalog of real-time events |
| [system-block-provider-migration.md](./system-block-provider-migration.md) | The proposal to decouple from TronGrid: the `IBlockProvider` design, research into alternative providers, and the migration plan |
| [system-chain-data-clickhouse.md](./system-chain-data-clickhouse.md) | The short-term copy of every committed block in ClickHouse's `tron` database, laid out after java-tron's protobuf messages: tables, naming rules, write path, and gaps |
| [system-chain-query-tools.md](./system-chain-query-tools.md) | The read-only AI tools that query the `tron` database as the `ai-agent` account, the response envelope they share, and the rule that no tool runs model-written SQL |
| [system-domain-types.md](./system-domain-types.md) | Why the types package must not depend on any one data source, the test for admitting a type, `IBlockTransaction`, and the known exceptions |

## Related

- [plugins-blockchain-observers.md](../plugins/plugins-blockchain-observers.md) — how to build observers that react to transactions
- [tron-chain-parameters.md](../tron/tron-chain-parameters.md) — how chain parameters are fetched and cached
- [environment.md](../environment.md) — behaviour of `ENABLE_SCHEDULER`, `TRONGRID_API_KEY`, and `SESSION_SECRET`
