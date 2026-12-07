# Tools Module

The tools module provides user-facing TRON blockchain utilities: address format conversion, energy estimation, bidirectional stake calculation, staking rewards by Super Representative, a check of the fees a wallet paid on its contract calls, signature verification, token approval checking, a counterparty check that grades an address before a visitor sends money to it or receives money from it, and timestamp/block conversion. Each tool has its own page accessible from the "Tools" navigation menu.

## Why This Matters

TRON developers and users frequently need to convert address formats, estimate energy costs, calculate staking yields, verify signatures, audit token approvals, and look up block timestamps. Without a centralized tools section, these operations require external websites or manual API calls. The tools module consolidates these utilities into the TronRelic interface with live network data powering all calculations.

## Architecture Overview

The module follows TronRelic's two-phase lifecycle with dependency injection. The calculator service reads from the shared `transactions` collection for energy statistics and calls ChainParametersService for live network parameters. The address converter and signature verifier are stateless. The one thing the module stores and schedules is the [staking rewards snapshot](#staking-rewards-calculator): one collection, `module_tools_staking_rewards`, and one job, `tools:staking-rewards-refresh`.

Besides the shared dependencies, which include `hookRegistry` (`IHookRegistry`), used to declare the module's pages to the [sitemap](#sitemap-entries), `init()` receives `pageBootstrap` (`IPageBootstrapService`), the pages module's bootstrap service, which the [Bootstrap tab](#admin-page-and-bootstrap-pages) lists and creates the module's CMS pages through, `widgetsService` (`IWidgetsService`), used to register the [tool widgets](#tool-pages-served-by-the-cms) those pages embed, and an optional `scheduler` (`ISchedulerService | null`), which runs the staking rewards refresh. With no scheduler, including `ENABLE_SCHEDULER=false`, the snapshot is never refreshed. Two more dependencies serve the [counterparty check](#counterparty-check): `counterpartyChainReader` (`ICounterpartyChainReader`), the blockchain module's chain reads bound to the `counterparty-check` ClickHouse account, and `counterpartySecuritySource` (`ICounterpartySecuritySource`), TronScan's account flags through the providers module. Two serve the [fees paid check](#fees-paid-check): `feesPaidChainReader` (`IFeesPaidChainReader`), the blockchain module's chain reads bound to the `fees-paid` ClickHouse account, and `anonymousQuotaKey`, a function that turns a signed-out caller's request address into the id their ClickHouse reads are charged to.

**Backend** (`src/backend/modules/tools/`): ToolsModule implements IModule, creates services in `init()`, mounts routes and registers menu items in `run()`. Public routes are mounted at `/api/tools/*` and admin routes at `/api/admin/tools/*` via IoC.

**Frontend** (`src/frontend/modules/tools/`): Interactive client components for each tool. No SSR data fetching — tools are user-driven forms where loading states are appropriate for user-triggered API calls.

**Pages**: No route in code serves a tool. Every tool address belongs to a CMS page, served by the catch-all route like `/tools/whales`, with the tool embedded as a widget; see [Tool Pages Served by the CMS](#tool-pages-served-by-the-cms). `/tools` itself is the menu's category landing page.

## Service Registry Dependencies

The module resolves two shared services from `IServiceRegistry` during `init()`:

| Registry Key | Service | Purpose |
|---|---|---|
| `chain-parameters` | `IChainParametersService` | Live `energyPerTrx`, `bandwidthPerTrx`, and `energyFee` ratios for stake and energy calculations, and the `blockRewardSun` and `voteRewardSun` reward rates for the staking rewards calculator |
| `blockchain` | `IBlockchainService` | The activation-ancestry climb behind the Address Origins tool, resolved per request rather than at init so boot order cannot leave a stale reference |

`chain-parameters` is required at init — `init()` throws if it is missing, causing application shutdown per the fail-fast convention. `blockchain` is resolved lazily and throws only if a request reaches the origins stream with no such service registered. The TronWeb instance used for signature verification and address normalization is not a registry service: `init()` builds it from `TronGridClient.createTronWeb()`.

## Available Tools

Each URL is the default address of the tool's [CMS page](#tool-pages-served-by-the-cms).

| Tool | URL | API Endpoint | Description |
|------|-----|-------------|-------------|
| Address Converter | `/tools/address-converter` | `POST /api/tools/address/convert` | Hex to base58check and reverse |
| Address Generator | `/tools/address-generator` | None; runs in the browser | New wallet with a recovery phrase, or a vanity address search; keys never leave the device |
| Energy Estimator | `/tools/energy-estimator` | `POST /api/tools/energy/estimate` | Daily energy needs, the stake that covers them, and the burn cost of not staking |
| Stake Calculator | `/tools/stake-calculator` | `POST /api/tools/stake/from-trx` and `/from-energy` | Bidirectional TRX/energy calculation |
| Staking Rewards | `/tools/staking-rewards` | `GET /api/tools/staking-rewards` | Yearly voting reward through each top-127 Super Representative, after commission |
| Fees Paid | `/tools/fees-paid` | `POST /api/tools/fees-paid/check` | TRX a wallet burned for energy and bandwidth on its recent contract calls, and what renting that energy would have cost |
| Signature Verifier | `/tools/signature-verifier` | `POST /api/tools/signature/verify` | Wallet signature verification |
| Approval Checker | `/tools/approval-checker` | `POST /api/tools/approval/check` | Scan TRC20 token approvals (requires login) |
| Address Origins | `/tools/address-origins` | `GET /api/tools/origins/stream` (SSE) | Trace a wallet's activation chain to its originator; multi-wallet + full ladder require login |
| Counterparty Check | `/tools/counterparty-check` | `POST /api/tools/counterparty/check` | Risk signals about an address before sending to it or receiving from it; the chain and TronScan signals require login |
| Timestamp Converter | `/tools/timestamp-converter` | `POST /api/tools/timestamp/convert` | Bidirectional timestamp/block/date conversion |

### Energy Estimator Costs Are Burn Costs

The estimator prices its cost figures with the chain's `energyFee`, which is what the network burns in TRX for each unit of energy an account lacks (100 SUN today). That is not a rental price: energy rental markets usually charge a fraction of it, so calling the figure "rent" overstated renting several times over. The response therefore names the figures `burnPriceSun`, `burnCostPerDayTRX`, `burnCostPerMonthTRX`, and `burnMatchesStakeDays` (the days of burning that add up to the TRX staking would lock), and the page labels them as burn costs. Core holds no energy market data, so the estimator shows no rental price. The [fees paid check](#fees-paid-check) does show one, which it gets from whichever component answers the `http.energyRentalQuotes` hook.

### Tool Pages Served by the CMS

Every tool page belongs to the CMS, the same way `/tools/whales` does: no route in code serves their addresses, and the catch-all route serves the CMS page managed by the [pages module](../pages/README.md). An admin creates each page from the [Bootstrap tab](#admin-page-and-bootstrap-pages); nothing is created automatically, and each address answers 404 until a curator approves its page. The page text and search metadata are then edited on `/system/pages` without a deploy.

Each tool takes three parts: a widget type the page embeds, a frontend renderer for it in `components/widgets/widgets.core.ts`, and a proposed page offered on the Bootstrap tab. The ids and default addresses live in `@/types` so the backend and frontend name the same strings.

| Tool | Widget type id (`@/types`) | Frontend renderer, draws | Proposed page | Default address (`@/types`) |
|---|---|---|---|---|
| Stake Calculator | `tools:stake-calculator` (`STAKE_CALCULATOR_WIDGET_TYPE_ID`) | `StakeCalculatorWidget`, `StakeCalculatorForm` | `services/STAKE_CALCULATOR_PAGE_PROPOSAL.ts` | `STAKE_CALCULATOR_PATH` |
| Staking Rewards | `tools:staking-rewards` (`STAKING_REWARDS_WIDGET_TYPE_ID`) | `StakingRewardsWidget`, `StakingRewardsCalculator` | `services/STAKING_REWARDS_PAGE_PROPOSAL.ts` | `STAKING_REWARDS_PATH` |
| Energy Estimator | `tools:energy-estimator` (`ENERGY_ESTIMATOR_WIDGET_TYPE_ID`) | `EnergyEstimatorWidget`, `EnergyEstimatorForm` | `services/ENERGY_ESTIMATOR_PAGE_PROPOSAL.ts` | `ENERGY_ESTIMATOR_PATH` |
| Timestamp Converter | `tools:timestamp-converter` (`TIMESTAMP_CONVERTER_WIDGET_TYPE_ID`) | `TimestampConverterWidget`, `TimestampConverterForm` | `services/TIMESTAMP_CONVERTER_PAGE_PROPOSAL.ts` | `TIMESTAMP_CONVERTER_PATH` |
| Address Converter | `tools:address-converter` (`ADDRESS_CONVERTER_WIDGET_TYPE_ID`) | `AddressConverterWidget`, `AddressConverterForm` | `services/ADDRESS_CONVERTER_PAGE_PROPOSAL.ts` | `ADDRESS_CONVERTER_PATH` |
| Address Generator | `tools:address-generator` (`ADDRESS_GENERATOR_WIDGET_TYPE_ID`) | `AddressGeneratorWidget`, `AddressGeneratorForm` | `services/ADDRESS_GENERATOR_PAGE_PROPOSAL.ts` | `ADDRESS_GENERATOR_PATH` |
| Signature Verifier | `tools:signature-verifier` (`SIGNATURE_VERIFIER_WIDGET_TYPE_ID`) | `SignatureVerifierWidget`, `SignatureVerifierForm` | `services/SIGNATURE_VERIFIER_PAGE_PROPOSAL.ts` | `SIGNATURE_VERIFIER_PATH` |
| Approval Checker | `tools:approval-checker` (`APPROVAL_CHECKER_WIDGET_TYPE_ID`) | `ApprovalCheckerWidget`, `ApprovalCheckerForm` | `services/APPROVAL_CHECKER_PAGE_PROPOSAL.ts` | `APPROVAL_CHECKER_PATH` |
| Address Origins | `tools:address-origins` (`ADDRESS_ORIGINS_WIDGET_TYPE_ID`) | `AddressOriginsWidget`, `AddressOriginsTool` | `services/ADDRESS_ORIGINS_PAGE_PROPOSAL.ts` | `ADDRESS_ORIGINS_PATH` |
| Counterparty Check | `tools:counterparty-check` (`COUNTERPARTY_CHECK_WIDGET_TYPE_ID`) | `CounterpartyCheckWidget`, `CounterpartyCheckForm` | `services/COUNTERPARTY_CHECK_PAGE_PROPOSAL.ts` | `COUNTERPARTY_CHECK_PATH` |
| Fees Paid | `tools:fees-paid` (`FEES_PAID_WIDGET_TYPE_ID`) | `FeesPaidWidget`, `FeesPaidForm` | `services/FEES_PAID_PAGE_PROPOSAL.ts` | `FEES_PAID_PATH` |

**Widget types.** Every widget type is registered in `run()` through `IWidgetsService.registerType` with `tools` as the owner, is embeddable, and takes no settings. The nine tools that need no server data are listed in `services/TOOL_FORM_WIDGET_TYPES.ts`, built by `createToolFormWidgetType`, and their fetcher returns `{}`; add a form tool to that list to register it. Two widgets are built separately because their fetchers read server data: staking rewards reads the stored snapshot (see [Staking Rewards Calculator](#staking-rewards-calculator)), and fees paid reads the span of stored chain history (see [Fees Paid Check](#fees-paid-check)).

**Proposed pages.** Each proposal has a title, description, keywords, and a body of a heading and intro line followed by the widget in a ` ```widget ` block that `buildRequiredWidgetEmbed` writes with `"required": true`. `source: 'tools-module'` is the actor a curator sees. Every proposal from the energy estimator to the counterparty check carries the title, description, keywords, heading, and intro line its built-in page used, so approving it changes no visible text. The fees paid page never had a built-in page, and its proposal also carries supporting text below the widget.

**Links that carry values.** Six widgets read the page link's query string with `useSearchParams` inside a Suspense boundary whose fallback is the same form with empty fields, so the form is in the server HTML either way.

| Widget | Reads | Then |
|---|---|---|
| Address Converter | `?address=` | Fills the field |
| Approval Checker | `?address=` | Fills the field when the value is a valid TRON address |
| Address Origins | `?address=` | Fills the first wallet row when the value is a valid TRON address |
| Counterparty Check | `?address=`, `?direction=` (`send` or `receive`) | Fills the field and the direction when the address is a valid TRON address; never runs a check on load, because the visitor has to choose the direction |
| Signature Verifier | `?wallet=` (or `?address=`), `?message=`, `?signature=` | Fills the fields, and verifies once on load when all three are present |
| Fees Paid | `?address=` | Fills the field and runs the check once on load when the value is a valid TRON address, so a shared link opens on its answer |

The address chip menu (`components/ui/AddressChip/forwardableTools.ts`) links to the converter, the approval checker, Address Origins, the counterparty check, the fees paid check, and the signature verifier at their default addresses with `?address=`. A contract's chip offers only the converter and the counterparty check. Until a page is approved its menu entry leads to a 404, and after an admin renames a page the catch-all route's redirect to the new slug drops the query string.

**Sessions.** The approval checker endpoint requires login, so its form shows a sign-in note to a signed-out visitor, and Address Origins limits a signed-out visitor to one wallet and one hop. Both decide this in the browser from the server-seeded session, so the server sends the widget nothing specific to the visitor. The counterparty check is the opposite: its endpoint decides the tier from the session and marks each withheld signal `not-checked` with the reason `sign-in`. The widget lists each withheld signal with a line saying it needs an account, and draws one sign-in button above the list. When the visitor signs in, the form runs the same check again without another click.

**Large tools load separately.** `widgets.core.ts` is loaded with the site layout, so a widget's static imports are downloaded on every page. `AddressGeneratorWidget` and `AddressOriginsWidget` load their tool through `next/dynamic`, which keeps the generator's QR code library and the tracer's panel, chain, and streaming hook in chunks fetched only on a page that embeds them, while the tool still renders on the server. The generator's notice that keys never leave the browser, and the tracer's reading guide, are part of the widget, so editing the page text cannot remove them.

**Why the embed is required.** The pages module describes a page with a required embed as a `WebApplication` in its structured data, because the page is that widget's tool page; without the flag the page goes out as an `Article`. The flag also withholds a page whose widget type is unregistered, but these widget types are core and always registered, so that never happens here. A page created before the flag was added keeps its old body, so an admin adds `"required": true` to its ` ```widget ` block on `/system/pages`.

**The Tools step of the breadcrumb is a placement, not the address.** A CMS page's breadcrumb trail comes from the pages module's [page structure](../pages/README.md#page-structure), which places pages under roots by content id. A tool page shows Home, Tools, then itself only while it is placed under the Tools root on `/system/pages` → Structure. Migration `module:pages:012_seed_page_structure` created the Tools root and placed the tool pages that existed when it ran, and it creates that root empty on an installation that had none, so a page created from the Bootstrap tab afterwards still has a root to be placed under. A page created from the Bootstrap tab afterwards is placed when it is created: `services/TOOLS_BOOTSTRAP_PAGES.ts` sets `rootUrl` to `TOOLS_CATEGORY_PATH` (`/tools`) on every proposal in one step, so an entry added later is covered too. The placement is a default. An admin can move or remove the page on the Structure tab, and if the Tools root has been deleted or given another address, the page is still created and is left unplaced. See [Placing a new page](../pages/README.md#placing-a-new-page).

**The address is a default, not a fixture.** Each page is created at its default address, and from then on the CMS rules apply to it like any page. If an admin changes its slug, the pages module keeps the old address in the page's redirect history, and the catch-all route redirects visitors to the new one.

**Translated addresses.** A page is served in a language only while it has a published translation into that language, with no English fallback, so `/ru/tools/stake-calculator` answers 404 until the page's Russian translation is published on `/system/pages`. Copy the ` ```widget ` block into each translated body unchanged. Translations stored for the old built-in pages under `tools.energyEstimator.meta.*`, `tools.timestampConverter.meta.*`, `tools.addressConverter.meta.*`, `tools.addressGenerator.meta.*`, `tools.signatureVerifier.meta.*`, `tools.approvalChecker.meta.*`, `tools.addressOrigins.meta.*`, their `title` and `subtitle` keys, and `tools.addressOrigins.page.title` and `.page.subtitle` are no longer read; a translated page's metadata and heading come from its CMS translation.

## Staking Rewards Calculator

`/tools/staking-rewards` shows the yearly reward a voter earns through each of the top 127 Super Representatives (SRs), after the SR's commission, and applies the chosen SR's rate to a stake the visitor types. One staked TRX is one vote. The address belongs to a CMS page on the same terms as the [other CMS-served tools](#tool-pages-served-by-the-cms): it answers 404 until that page is approved, and its embed is marked required.

**Why it is stored, not computed per request.** Each SR's commission (TRON's "brokerage") is one `/wallet/getBrokerage` call, so a full computation is about 130 TronGrid requests on the queue block sync shares. The `tools:staking-rewards-refresh` job (`0 10 */6 * * *`) does it every six hours and stores the result; the widget and the endpoint only read the stored copy. `run()` also starts one refresh, not awaited, when nothing is stored yet, so a new deployment does not wait six hours. Concurrent refreshes share one run.

| Part | Where | What it does |
|---|---|---|
| Formula | `services/buildStakingRewardsSnapshot.ts` | Pure function. Vote reward per vote per year = `voteRewardSun` × blocks per year ÷ votes of the top 127, the same for each of them. Block reward for each of the top 27 = `blockRewardSun` × blocks per year ÷ 27 ÷ that SR's votes. Both × (1 − commission). The counts 127 and 27 are protocol constants, not chain parameters. Blocks per year come from `blockchainConfig.network.blockIntervalSeconds` |
| Service | `services/StakingRewardsService.ts` | Reads the reward rates from the `chain-parameters` service, votes from `/wallet/listwitnesses`, and each top-127 commission from `/wallet/getBrokerage`, one at a time through `TronGridClient`. Replaces the single document `{ _id: 'latest' }` in `module_tools_staking_rewards`. A missing reward rate throws and leaves the previous snapshot in place rather than guessing |
| Types | `IStakingRewardsSnapshot`, `ISuperRepresentativeReward`, `STAKING_REWARDS_PATH`, `STAKING_REWARDS_WIDGET_TYPE_ID`, `TOOLS_JOB_PREFIX` in `@/types` | Shared by the backend, the proposed page, and the widget |
| Widget type | `services/createStakingRewardsWidgetType.ts`, id `tools:staking-rewards` | Embeddable, no settings. Its fetcher returns `{ snapshot }`, so the CMS page renders the table on the server. Frontend: `StakingRewardsWidget` in `widgets.core.ts`, which draws `StakingRewardsCalculator` |
| Proposed page | `services/STAKING_REWARDS_PAGE_PROPOSAL.ts` | Title, description, keywords, a heading and intro, then the widget marked `"required": true`. Offered on the Bootstrap tab |

The calculator works out per-year, per-month, and per-day TRX in the browser (`lib/estimateStakingReward.ts`) as simple interest, because rewards are claimed by hand at most once a day and only compound if re-staked. The block reward assumes each producer makes an equal share of blocks, so a producer that misses blocks pays slightly less than shown. Before the first refresh finishes, the widget says the figures are being calculated.

## Fees Paid Check

`/tools/fees-paid` shows what one wallet burned in fees on the smart contract calls it signed, which includes every USDT transfer it sent, over the chain history ClickHouse holds. A visitor types any address. Nothing is signed and no wallet is connected, and a signed-out visitor gets the same answer as a signed-in one.

**What a check reads.** Two ClickHouse reads through the blockchain module's `FeesPaidChainReader`, one TronGrid account lookup, the latest TRX close from the `'price-history'` service, and, when the wallet burned TRX for energy, the `http.energyRentalQuotes` hook. Only the chain reads can fail a check. The other three are extras: the service logs a warning and answers without whichever one could not be read. Each extra read also runs under a 5-second deadline (`FEES_PAID_EXTRA_READ_BUDGET_MS`) and is treated as unread when it passes it, because the browser abandons a check after 30 seconds and an unresponsive TronGrid holds the account lookup for about 45 seconds before it gives up.

| `status` (`FeesPaidStatus`) | When |
|---|---|
| `burned` | The wallet burned TRX for energy on at least one call |
| `covered` | It sent calls and burned no TRX for energy |
| `quiet` | The account exists and signed no contract call in the span |
| `inactive` | The account record says it was never activated, and it signed no call. `burn` and `account` are null |

A failed account lookup never produces `inactive`, because a TronGrid outage must not tell a visitor their wallet does not exist.

**The span is read, not configured.** `FeesPaidService.window()` returns the first and last stored block that has transactions and a receipt for each of them, which follows the chain data's retention setting. An empty block does not count, because block sync marks it as having its receipts whether or not receipts are being collected, so a deployment that collects none has no span and every check answers `unavailable`. The widget's fetcher puts that span in the server HTML, and the form and the result both state it. Do not write a number of days into the page text or the UI; `__tests__/TOOLS_BOOTSTRAP_PAGES.test.ts` checks the proposed page for one.

**Sampled answers.** A check sums the wallet's newest 5,000 calls (`FEES_PAID_CALL_LIMIT`). When the wallet sent more, `truncated` is true and `coveredFrom` is the time of the oldest call summed, so `coveredDays`, the rental comparison, and `projectedMonthlyFeeTrx` all use that shorter span. `coveredDays` is rounded to whole days and is never below 1, while the projection divides by the exact time the span covers, and is null when that is less than a day. When ClickHouse refuses the full read as too large, the service retries once with 500 calls (`FEES_PAID_REDUCED_CALL_LIMIT`). No other failure is retried, because a second read cannot fix a used-up quota.

**Rental comparison.** Core holds no market data. For a `burned` wallet the service asks the `http.energyRentalQuotes` hook what renting the burned energy over the covered days would have cost, and `pickCheapestRentalQuote` keeps the cheapest quote that covers the energy. Quotes come from plugins, so the function copies only the fields of `IEnergyRentalQuote` and drops any link that is not a path on this site. The result panel links to the provider's page and to the comparison page on this site, and never to a provider's own site. With no component answering the hook, `rental` is null and the panel shows the burn alone. A rental that would have cost more is returned with a negative `savingsTrx`, and the panel says so instead of showing a saving.

**Who pays for the reads.** The reads run as the `fees-paid` [ClickHouse account](../clickhouse-accounts/README.md), whose limits an admin tunes on `/system/system` → ClickHouse. A signed-in caller's user id is the quota key. A signed-out caller's key is `anon:` followed by a salted hash of their network range, built by the `anonymousQuotaKey` function bootstrap passes in, so no IP address reaches ClickHouse's query log. The service reuses the span for ten minutes and each wallet's answer for five (up to 500 wallets, oldest dropped first). A failed check is never cached, so one caller's used-up quota is not served to the next caller.

| Part | Where | What it does |
|---|---|---|
| Service | `services/FeesPaidService.ts` | Runs the reads, picks the status, works out the covered days, the rental saving, and the monthly projection, and holds both caches. The answers are kept in `lib/ExpiringCache.ts`, which the counterparty check shares |
| Account figures | `services/buildFeesPaidAccount.ts` | Balance, TRX staked for energy, stake delegated in, and the energy a day that stake gives, from the TronGrid account record. `{}` means never activated |
| TRX price | `services/readLatestTrxUsdPrice.ts` | Resolves `'price-history'` per call and returns the newest daily close from the last three days, or null |
| Quote choice | `services/pickCheapestRentalQuote.ts` | The checks on plugin quotes described above |
| Chain reads | `blockchain/chain-query/FeesPaidChainReader.ts` | Owned by the blockchain module; see its [README](../blockchain/README.md) |
| Controller | `api/FeesPaidController.ts` | Validates the address, picks the quota key, and maps each failure reason to a status code |
| Widget type | `services/createFeesPaidWidgetType.ts`, id `tools:fees-paid` | Embeddable, no settings. Its fetcher returns `{ window }` (`IFeesPaidWidgetData`), null when the span could not be read |
| Types | `IFeesPaidResult`, `IFeesPaidWindow`, `IFeesPaidChainReader`, `FeesPaidStatus`, and the rest under `packages/types/src/tools/`; `IEnergyRentalQuote` under `packages/types/src/hooks/` | Shared by the backend, the blockchain module's reader, the widget, and any plugin answering the hook |

| Endpoint | Body | Returns |
|---|---|---|
| `POST /api/tools/fees-paid/check` | `{ address }`; base58 or hex | `{ success: true, result: IFeesPaidResult }`, with `Cache-Control: no-store`. 400 for an address that fails its checksum. When the chain cannot be read, `{ success: false, error, reason }` with 429 for `quota` and 503 for `busy`, `too-large`, `unavailable`, and `failed` |

Frontend: `src/frontend/modules/tools/components/FeesPaid/`. `FeesPaidWidget` reads `?address=` and passes the span to `FeesPaidForm`, which draws `FeesPaidResultPanel` under the field.

## Counterparty Check

`/tools/counterparty-check` investigates a third-party address before the visitor sends money to it or agrees to receive money from it. The visitor gives the address and a direction, `send` or `receive`. The check returns eight graded signals and a verdict. The direction changes some rules and the order the signals are shown in (`COUNTERPARTY_SIGNAL_ORDER` in `@/types`): a send leads with impersonation, because address poisoning is how most mistaken sends happen, and a receive leads with the taint signals, because the visitor's worry is where the money came from.

**Levels.** Each signal is `stop`, `check`, `clear`, or `not-checked` with a `CounterpartyNotCheckedReason`. A read that failed is always `not-checked`, never `clear`, because a person deciding whether to pay must not read a failed check as a clean one. A chain read that succeeded over a window ClickHouse holds no blocks for counts as failed and reports `incomplete-history`, because every chain signal grades the absence of a finding as `clear`. The test is "no blocks at all" (`coverage.presentBlocks === 0`), not "every block": the window is the whole retention, and one ingest gap anywhere in it would otherwise switch every chain signal off. The verdict is the worst level among the signals that ran, and `not-checked` only when none ran.

| Signal | Source | `stop` | `check` | Signed out |
|---|---|---|---|---|
| `risk-tags` | The address tags module's active tags on the address | Any tag `getAddressTagWarnings` lists, such as `ofac:sdn` or `usdt:frozen` | — | Runs |
| `account` | TronGrid `/wallet/getaccount` | — | Never activated; a contract when sending; younger than 7 days (`NEW_ACCOUNT_DAYS`) | Runs |
| `control` | The owner permission from the same record | — | The owner permission no longer holds the account's own key (`classifyOwnerControl`) | Sign-in prompt |
| `tronscan` | TronScan account security, through the providers module | Blacklisted, fraud transactions, or fraud token creator | Memo spam | Sign-in prompt |
| `direct-exposure` | `contacts` chain read, tagged | Received value from a flagged address | Sent value to a flagged address | Sign-in prompt |
| `flow-exposure` | `flow` chain read, tagged; forward for a send, backward for a receive | — | A flagged address on the largest flows within two hops | Sign-in prompt |
| `impersonation` | `lookalikes` chain read over the first 200 contacts (`COUNTERPARTY_LOOKALIKE_CONTACT_LIMIT`) | The address shares its first and last characters with a contact's other counterparty, never moved value with that contact, and the other counterparty did | The same lookalike pattern where neither side moved value with the contact | Sign-in prompt |
| `permission-changes` | `permissionChanges` chain read | — | Any permission update in the retention window | Sign-in prompt |

Contact that never carried value, meaning no transfer of at least 1 TRX or 1 USDT, is listed under `direct-exposure` but does not raise its level, because flagged addresses send worthless transfers to thousands of strangers. A `flow` trace that a read limit cut short with no hits is `not-checked` with `too-large`, because the hops it did not read may hold one. The trace follows only the five largest transfers at each address and expands only the fifteen largest addresses per hop, so `clear` means no flagged address on the largest flows rather than on every path. A branch that cap left out does not make the trace `not-checked`: the cap applies to nearly every active address, so counting it would leave this signal never running and discard the hits the largest flows do find. When the address shares a lookalike pattern but did move value with the contact, it is the address being imitated, recorded with the role `imitated`, and the signal stays clear. When neither side moved value, the match is recorded as `unproven` and asks for a check rather than a stop. "Value" means at least 1 TRX or 1 USDT, so a genuine wallet whose business with the contact was in another token has no value of its own, and calling it the imitator on that evidence alone would turn the signal against the victim.

**Why signed-out visitors get less.** The two signals a signed-out visitor gets cost at most one TronGrid call and one tag lookup. The chain reads spend ClickHouse time, which is charged to the signed-in visitor's own hourly quota on the `counterparty-check` account (the user id is the quota key), and TronScan calls spend the deployment's API key. The server decides the tier from `req.authSession`, so a caller cannot ask for more.

**Reports are reused.** The service keeps each report for five minutes (`COUNTERPARTY_REPORT_TTL_MS`), up to 500 reports (`COUNTERPARTY_REPORT_CACHE_SIZE`), oldest dropped first. A page reload, or a shared link opened by several people, then costs no ClickHouse read, TronScan call, tag lookup, or TronGrid call. A reused report can miss a change made in those five minutes, such as an address tagged `usdt:frozen` a minute ago. `checkedAt` stays the time the check ran, and the page shows it, so a visitor sees a reused report's real age.

| Rule | Behaviour |
|---|---|
| Key | The address, the direction, and the tier (signed in or not). The direction changes the grading, and the tier decides which signals run |
| Visitor | Not part of the key. A report says nothing about who asked for it, so a signed-in visitor can be given the report another signed-in visitor's check produced, and none of their quota is spent |
| Failed reads | A report holding a signal that is `not-checked` for `unavailable`, `quota`, `busy`, `too-large`, `incomplete-history`, or `failed` is never kept, so one visitor's used-up quota or a passing outage is not served to the next visitor |
| Settled reasons | `sign-in`, `not-applicable`, `disabled`, and `not-configured` do not stop a report being kept, because a second check would give them again (`SETTLED_NOT_CHECKED_REASONS`). A reason added to `CounterpartyNotCheckedReason` later counts as a failed read until it is listed there |
| Cut-short trace | A report whose `flow` trace a read limit stopped early is never kept, even though the signal reads `check` rather than `not-checked` because the trace already found a flagged address. The limit can be the visitor's own used-up quota, so a later check may read the hops this one did not. The visitor whose check was cut short still sees what it found |
| Settings | Saving the check's settings on `/system/tools` drops every stored report, so the TronScan switch applies to the next check. A check that was already running when the settings were saved does not store its report, because it graded that report under the settings it read before its reads began. A change to the TronScan vendor on `/system/system` reaches reused reports within five minutes |

**The account record is also reused on its own.** The service keeps each address's account record for five minutes (`COUNTERPARTY_ACCOUNT_TTL_MS`), for up to 500 addresses (`COUNTERPARTY_ACCOUNT_CACHE_SIZE`). The record does not depend on the direction or the tier, so a visitor who checks the other direction, or signs in and has the form run the check again, needs a new report but adds no call to the TronGrid queue block sync shares. A failed lookup is never cached. A report built from a reused record is kept only until that record is five minutes old, so no signal in any report is more than five minutes old. Both caches are `lib/ExpiringCache.ts`, which the [fees paid check](#fees-paid-check) also uses for its answers.

| Part | Where | What it does |
|---|---|---|
| Service | `services/CounterpartyCheckService.ts` | Reads the account, TronScan, and the chain at the same time, then tags the target, its contacts, and the traced addresses together, grades, and sorts. Holds the report cache and the account record cache. Runs at most four ClickHouse reads at once, the account's concurrency limit: contacts, flow, and permission changes together, then the lookalike search over the contacts |
| Grading | `services/CounterpartySignalGrader.ts` | Every rule in the table above, as plain functions of the reads |
| Account source | `services/TronGridCounterpartyAccountSource.ts` | `{}` means never activated; `type: 'Contract'` marks a contract; `create_time` gives the age |
| Tag source | `services/RegistryCounterpartyTagSource.ts` | Resolves `'address-tags'` per call and keeps active tags only; null when the service is missing or throws. Looks up through `getTagsByAddressesInBatches` from `@/types`, because up to 2,000 contacts plus the traced addresses is more than the service's limit of `ADDRESS_TAG_BATCH_LIMIT` (1,000) per call, and an oversized call is refused whole |
| TronScan source | `services/TronScanCounterpartySecuritySource.ts` | Wraps `TronScanClient.getAccountSecurity` and reports whether the vendor is on and has a key |
| Chain reads | `blockchain/chain-query/CounterpartyChainReader.ts` | Owned by the blockchain module; see its [README](../blockchain/README.md) |
| Settings | `services/CounterpartyCheckSettingsStore.ts` | `{ tronScanEnabled }` under the `_kv` key `tools.counterpartyCheck.settings`, default on |
| Types | `ICounterpartyCheckResult`, `CounterpartySignal`, `ICounterpartyCheckAdminStatus`, and the rest under `packages/types/src/tools/` | Shared by the backend and the widget |

**TronScan needs two switches and a key.** The check asks TronScan only when its own switch on `/system/tools` → Settings is on, the TronScan vendor is enabled on `/system/system` → Configuration, and the vendor has an API key. With the check's switch off the signal reads `disabled`; with the vendor off it also reads `disabled`; with no key it reads `not-configured`. The Settings tab shows the vendor state beside the switch so an admin can see which one to change.

| Endpoint | Body | Returns |
|---|---|---|
| `POST /api/tools/counterparty/check` | `{ address, direction }`; the address may be base58 or hex | `{ success, result: ICounterpartyCheckResult }`; 400 for an address that fails its checksum |

## Admin Page and Bootstrap Pages

`/system/tools`, under the System container, has five tabs registered in the `tools-admin` menu namespace (`TOOLS_ADMIN_SUBMENU_NAMESPACE` in `@/types`): **Bootstrap**, **Settings** (the counterparty check's TronScan switch and the vendor state beside it), **Schedules** (`SchedulerMonitor` filtered by `TOOLS_JOB_PREFIX`), **Database** (`CollectionBrowser` with prefix `module_tools_`), and **Logs** (`SystemLogsMonitor` scoped to `tronrelic:tools`). An admin runs the staking rewards refresh by hand from the Schedules tab.

The Bootstrap tab lists the CMS pages the module ships, from `services/TOOLS_BOOTSTRAP_PAGES.ts`, with the state of the address each would take and a **Create** button. `init()` binds that list with `pageBootstrap.createCatalog(...)`, and clicking Create proposes the page through the catalog, which calls `IPageService.proposePage`, the same path an AI tool uses, so it waits in `/system/curation` and nothing changes for visitors until a curator approves it. Each page is proposed under the Tools root of the page structure, which the curation queue shows as "Placed under". To offer another page, add an entry to that file. The tab draws the shared `PageBootstrapPanel` from `modules/pages`, which plugins get as `context.system.PageBootstrapPanel`; the state rules and refusal statuses are documented once, in [Page Bootstrap](../pages/README.md#page-bootstrap).

| Endpoint | Returns | Notes |
|---|---|---|
| `GET /api/admin/tools/bootstrap` | `{ success, pages: IToolsBootstrapPage[] }` | One row per offered page, with its `state` and the page holding the address, if any |
| `POST /api/admin/tools/bootstrap/:id` | `{ success, page, curationId }`, 201 | A refusal takes the status `PAGE_BOOTSTRAP_REFUSAL_STATUS` maps its reason to: 404 for an unknown entry, 409 when a page holds the address, 503 when curation is not running |
| `GET /api/admin/tools/counterparty-check/settings` | `{ success, status: ICounterpartyCheckAdminStatus }` | The check's settings, and whether the TronScan vendor is enabled and has a key |
| `PUT /api/admin/tools/counterparty-check/settings` | `{ success, status }` after the change | Body `{ tronScanEnabled?: boolean }`; unknown fields are refused with 400 |

All four sit behind `createAdminRateLimiter('tools-admin')` and `requireAdmin`.

**When Create is offered.** A page is created only when no page holds its address at that moment, and the button can be used again whenever the address is free, however many times the page existed before. The catalog asks `IPageService.findPageHoldingSlug` (any review or deletion state, slug or redirect history) and reports one of the `PageBootstrapState` values. The pages module refuses a new page on any address another page holds, and it counts a soft-deleted page and a page whose proposal was rejected as holding theirs, because deletion is soft and there is no purge. So in the `rejected`, `deleted`, and `redirect` states the button is replaced by a note naming the holding page; the admin acts on that page in `/system/pages`. Two clicks racing past the check still create one page, because the pages module refuses the second.

The Signature Verifier supports direct URL linking via query parameters: `/tools/signature-verifier?wallet=T...&message=hello&signature=0x...` — its widget fills the form and verifies on page load; see [Links that carry values](#tool-pages-served-by-the-cms).

## Security

### Rate Limiting and Authentication

Endpoints are rate-limited at 30 requests per 60-second window per IP address, using the same Redis-backed `createRateLimiter` infrastructure as other public routes. All tools are unauthenticated except the approval checker, which is gated by the shared `requireLogin` middleware (`api/middleware/require-login.ts`) and has its own tighter limiter (10 requests per 60 seconds).

The counterparty check is public and has its own limiter at 10 requests per 60 seconds, because a signed-in check runs about seven ClickHouse reads and a TronScan call, and even a signed-out one makes a TronGrid call on the queue block sync shares. Both figures are for a check that [reuses nothing](#counterparty-check): a report or an account record from the last five minutes is served without those reads.

The fees paid check is public and limited to 6 requests per 60 seconds. It is the one tool that lets a signed-out caller start ClickHouse reads, up to three for a check that misses the cache. The limiter keeps one address from holding the `fees-paid` ClickHouse account busy, and that account's hourly quota and concurrency limit bound what gets past it.

The origins stream has its own limiter too, at 6 requests per 60 seconds. It is the one endpoint whose cost is not bounded by its own request: a signed-in caller can ask for ten wallets climbed twenty hops, and each uncached hop is two or three throttled TronGrid calls on the queue live block sync shares. At the general 30-per-minute limit one caller could commission tens of thousands of provider calls and leave the block feed running behind.

### Async Error Handling

All route handlers are wrapped with `asyncHandler` so that thrown errors (Zod validation failures, service exceptions, TronGrid timeouts) reach the global error handler middleware instead of becoming unhandled promise rejections.

### Address Origins Streaming and Access Tiers

`GET /api/tools/origins/stream` is a Server-Sent Events endpoint (the tool's parents must appear as they resolve, not after the whole climb). It is intentionally public but **branches on the session**: an anonymous caller gets one address climbed a single hop (its immediate parent), while a valid session unlocks up to ten wallets climbed to the full depth cap, with ancestors shared across wallets highlighted. The gate is enforced server-side in `AddressOriginsService.resolvePlan` — the client cannot lift its own tier. The climb itself lives on the core blockchain service; the tool only adds the gating policy and the SSE plumbing. Wallets are climbed **round-robin** — the handler holds one `climbActivationAncestrySteps()` generator per wallet and advances each by a single hop per pass — so every ladder grows together instead of the tenth wallet sitting blank until the first nine finish. Cost is unchanged: the walk is one throttled provider call at a time either way, and every hop is paced as described under [Upwalk Pacing](#upwalk-pacing). All wallets share one per-request edge cache so converging ladders fetch a common tail once, and resolved edges are memoized in Redis by the blockchain service, so a wallet traced twice costs nothing the second time (see the [blockchain module README](../blockchain/README.md)).

### Upwalk Pacing

Each upward step of a ladder — one hop — occupies at least `ORIGINS_UPWALK_INTERVAL_MS` (2 seconds), set in `services/address-origins.service.ts`. Core already spaces individual TronGrid calls 200ms apart, but that spacing protects the provider from the process as a whole. This one stops a single origins request spending all of that allowance on itself while live block sync waits behind it. The interval applies to hops, not to calls: the two or three provider calls inside one hop still run at core's rate.

| Rule | Behaviour |
|---|---|
| Scope | One `CallPacer` per request, built by `AddressOriginsService.createUpwalkPacer()` and shared by every ladder in that request. Adding wallets lengthens the trace instead of multiplying its provider load. |
| Measurement | Start to start. The interval is measured from when a hop starts, and the wait happens after the hop's calls finish, so hops reach the client at an even cadence however long each one spent in the provider queue. A hop that already took longer than the interval is sent at once. |
| First hop | Not paced, so every ladder shows its first rung immediately. |
| Closing step | The final call, which reports how the climb ended rather than yielding a rung, is not paced. |
| Disconnect | The handler aborts the pacer's signal when the client closes, so a hop waiting out its interval stops waiting. |
| Cached hops | Paced like any other. The tool cannot see whether a hop came from the Redis edge cache, so a repeat trace takes as long as the first one. |

The pacer itself is `lib/CallPacer.ts`, a generic utility that knows nothing about blockchains. `climbSteps` wraps the core generator's `next()` in `pacer.run()` and decides per call whether to pad it.

### What Each Hop Publishes, and Why It Says So Much

A ladder of identical-looking rows invites the reader to treat every rung as the same kind of fact, and they are not. Each `hop` event therefore carries both parties of the activation (`activatorAddress`, `callerAddress`), which one the climb followed (`climbedAddress`), the account the hop explains (`subjectAddress`), any co-controllers of that account (`subjectControllers`), and a `caveats` list from `resolveHopCaveats`.

| Caveat | Meaning |
|---|---|
| `internal-transfer` | The activating value came out of a contract's balance — code, which owns nothing |
| `climbed-caller` | The rung is the signer of that contract call, followed because the contract leads only to its deployer |
| `caller-unresolved` | An internal activation whose signer could not be read, so the rung is the contract and everything above it is that contract's history |
| `creation-time-unverified` | The subject carries no creation stamp, so the attribution rests on the transaction type alone |

The UI draws each wallet's climb as a single chain: a continuous rule down the left, a numbered disc per rung, and the words "activated by" with the edge's own date printed on the rule between one account and the next. Each caveat code becomes a `<Badge>` whose explanation is reachable by pointer and by touch through `<Tooltip>`, and is also carried as visually hidden text so assistive technology reads it without a tab stop on every chip. The party the climb passed over is offered beneath the rung as "Trace the contract", and each co-controller as "Trace a controller".

Two surfaces carry the claims no per-rung chip can make. A **Common ground** panel names every account reached by more than one of the compared wallets, with how many reached it and how far up it sat in each — the finding the multi-wallet mode exists to produce, stated directly rather than left for the reader to spot. Beside it a standing **reading guide** is always on screen rather than behind a disclosure, because the conclusions it warns against are the ones a reader forms while the chains are still filling in: that activation is a fee payment rather than ownership, that a shared account is only as meaningful as it is rare, and that a chain which ends has run out of indexed history rather than reached an origin.

Convergence is the only thing the page spends `--color-primary` on. A shared account gets a filled disc on the rule and a tinted rung, so it is findable while scrolling several chains at once; every other signal on the results surface stays neutral or takes a status colour.

Frontend layout: `src/frontend/modules/tools/components/AddressOrigins/`, with the stream's own lifecycle in `src/frontend/modules/tools/hooks/useOriginTrace.ts`.

The handler sets `Cache-Control: no-transform` to opt out of the global `compression()` middleware (which would otherwise buffer events), writes an SSE comment every 20 seconds so a proxy cannot time out a climb that is waiting on a deep provider queue, and owns its own error handling for every write including the opening `start` event — once the stream opens the response is committed, so an error that escaped to the global middleware would try to rewrite a response that already has a status and a body.

### Input Validation

The controller validates all inputs with Zod schemas before reaching service code. Upper bounds prevent overflow in arithmetic operations and cache key pollution.

| Field | Type | Bounds |
|---|---|---|
| `contractType` | string | 1-100 characters |
| `averageMethodCalls` | integer | 1-10,000 |
| `expectedTransactionsPerDay` | integer | 1-1,000,000 |
| `trx` | number | 1-100,000,000,000 |
| `energy` | number | 1-100,000,000,000 |
| `wallet` | string | min 34 characters |
| `message` | string | min 1 character |
| `signature` | string | min 1 character |
| `address` (approval) | string | 34-42 characters |
| `address` (counterparty) | string | 34-44 characters after trimming, then a checksum check |
| `address` (fees paid) | string | 34-44 characters after trimming, then a checksum check |
| `direction` | enum | `send` or `receive` |
| `timestamp` | integer | 0-32,503,680,000 (optional) |
| `blockNumber` | integer | 1-999,999,999,999 (optional) |
| `dateString` | string | max 100 characters (optional) |

### Cache Key Sanitization

The `contractType` value flows into a Redis cache key for energy stats aggregation. Before interpolation, the value is stripped of non-alphanumeric characters (except hyphens and underscores) and truncated to 100 characters to prevent cache namespace pollution.

## Menu Registration

The module creates a "Tools" container node in the `main` namespace with child entries for each tool, taken from `TOOL_PAGES` in `services/TOOL_PAGES.ts`. Menu items use memory-only persistence (recreated on each boot). The container sets no URL; the menu derives `/tools` from its label, and that address serves the category landing page listing every tool. The container also sets the landing page's description and `seoTitle`, the `<title>` search engines see, because the label "Tools" is too short to rank on. An admin can change or clear the search title in the item's **Search title** field on `/system/menu`, which saves an override that survives restarts. That form has no description field, so the description changes only in code. Children link to their respective `/tools/*` pages.

**Landing page sections.** The `/tools` landing page groups its cards under headings, with an "On this page" row of links to each, because the core tools and the plugins' cards together made one grid too long to scan on a phone. Each child names its heading through the menu node's `section` field (see the [menu README](../menu/README.md#landing-page-sections)), and the headings live in `TOOLS_MENU_SECTIONS` in `@/types`. A section appears in the order of its lowest-ordered card, so each section owns a band of `order` values:

| Section | `order` band | Core tools | Plugin cards |
|---|---|---|---|
| Energy and staking | 10–19 | Energy Estimator, Stake Calculator, Staking Rewards, Fees Paid | Energy Pools, Resource Tracker |
| Safety checks | 20–29 | Counterparty Check, Approval Checker, Address Origins | — |
| Wallet utilities | 30–39 | Address Generator, Address Converter, Signature Verifier, Timestamp Converter | — |
| Live network activity | 40–49 | — | Whales, TRC10 Tokens, Relic Tracker, Dust Tracker |
| Just for fun | 50–59 | — | Universe, BaZi Fortune |

A plugin that adds a card under Tools sets `section` to one of these headings and an `order` inside its band. It cannot import the constant, because plugins import only types from core, so it writes the string and checks it with `satisfies ToolsMenuSection`, which turns a misspelling into a compile error rather than a section of its own. A card with no section lands in a last section titled "Other". `__tests__/TOOL_PAGES.test.ts` keeps each core tool inside its band and every core icon distinct. An admin can move a card to another section, or clear its section, in the **Landing page section** field on `/system/menu`, which saves an override like the search title does.

## Sitemap Entries

The module owns `/tools`, so it declares it to the sitemap itself, through the `http.sitemapEntries` hook, rather than core listing it in `src/frontend/app/sitemap.ts`. In `run()` it registers a handler as `'core'` that appends one entry for `/tools` (priority 0.8, `weekly`, without `lastModified`). `services/buildToolsSitemapEntries.ts` builds the entries from the same `TOOL_PAGES` list as the menu, and would add one entry (priority 0.7) for each tool a route in code serves; a `url` not marked `cmsPage` must match a route folder under `src/frontend/app/[lang]/(site)/(core)/tools/`.

Every entry in `TOOL_PAGES` is marked `cmsPage` today, so the handler declares `/tools` alone. The pages module lists each published CMS page in the sitemap under its current address, with its real modification date and its language versions. Declaring the addresses here as well would list one that answers 404 before its page is approved, or that only redirects after an admin moves the page.

## Module Lifecycle

**init() phase:** Stores injected dependencies, registers TransactionModel with the database service, resolves `IChainParametersService` from the service registry, builds a TronWeb instance from `TronGridClient`, creates the address, calculator, signature, approval, timestamp, address-origins, and staking rewards services, creates ToolsController, builds the counterparty check service over the injected chain reader and TronScan source and creates its controller, builds the fees paid service over its injected chain reader and creates its controller, and binds `TOOLS_BOOTSTRAP_PAGES` with the injected `pageBootstrap` and creates `ToolsAdminController` over the resulting catalog. Does NOT mount routes or register menu items.

**run() phase:** Registers the Tools menu category and child items in the `main` namespace, the `/system/tools` entry under the System container, and the `tools-admin` tab row; registers the `http.sitemapEntries` handler that declares `/tools`; mounts the tools router at `/api/tools` with rate limiting and async error handling and the admin router at `/api/admin/tools`; registers every entry of `TOOL_FORM_WIDGET_TYPES` (`tools:stake-calculator`, `tools:energy-estimator`, `tools:timestamp-converter`, `tools:address-converter`, `tools:address-generator`, `tools:signature-verifier`, `tools:approval-checker`, `tools:address-origins`, `tools:counterparty-check`) and the `tools:staking-rewards` and `tools:fees-paid` widget types on the injected `widgetsService`; and, when a scheduler is present, registers `tools:staking-rewards-refresh` with the module logger and starts a first refresh if nothing is stored.

## Further Reading

- [modules.md](../../../docs/system/modules/modules.md) - Module system overview
- [modules-creating.md](../../../docs/system/modules/modules-creating.md) - Module creation guide
- [tron.md](../../../docs/tron/tron.md) - TRON energy system and network parameters
- [tron-chain-parameters.md](../../../docs/tron/tron-chain-parameters.md) - ChainParametersService architecture
