# Address Tags Module

Central CRUD authority for free-text tags on TRON wallet addresses. Every surface — REST, the `/system/address-tags` admin UI, future AI tools and sinks — is a thin wrapper around one singleton service, so tagging semantics (validation, idempotent batches, rename collapse) exist in exactly one place.

## Fast Facts

| Surface | Value |
|---|---|
| Module id | `address-tags` |
| Service registry name | `'address-tags'` (`IAddressTagService`) |
| Types | `@delphian/tronrelic-types` ≥ 6.15.0 (`IAddressTag`, `IAddressTagPair`, `IAddressTagGroup`, `IAddressTagRename`, `IAddressTagSource`, `IAddressTagAssertion`, `IAddressTagSyncResult`, `IAddressTagCount`, `IAddressTagSummary`, `IAddressTagService`) |
| Judgement types | `@/types` `packages/types/src/address-tags/`: `IAddressTagJudgement`, `IAddressTagJudgementInput`, `IAddressTagJudgementPage`, `IAddressTagJudgementLedger`, `IAddressTagRecordedChange`, and the `ADDRESS_TAG_JUDGEMENT_*` value lists and limits. See [Judgement Ledger](#judgement-ledger) |
| Collections | `module_address-tags_tags` (assignments), `module_address-tags_definitions` (what each machine source says its tags mean), `module_address-tags_judgements` (the append-only ledger of judgements and tag changes), `module_address-tags_tag-change-proposals` (agent tag changes waiting for a curator), and `module_address-tags_ledger-proposals` (agent ledger entries waiting for a curator), all MongoDB |
| Curation types | `address-tags:tag-change` — an agent's proposed tag change — and `address-tags:ledger-entry` — an agent's proposed ledger entry — both decided at `/system/curation` |
| Public API | `/api/address-tags/*` — no login except `/by-tag`, 120 requests a minute per IP |
| Admin API | `/api/admin/system/address-tags/*` — `requireAdmin` |
| Admin UI | `/system/address-tags` — Submenu Pattern tab row (namespace `address-tags`), in this order: **Tags** (vocabulary summary panel over one row per address, server-grouped by `searchAddresses` so a page never splits an address), **Judgements** (one address's judgement ledger and the form that appends to it; `?tab=judgements&address=<base58>` opens it on that address), **Sources** (per-source ingestion status, run-now, and screen-one-address, whose form appears only once the Chainalysis switch is on and a key is saved; until then the panel points to Settings), **Schedules** (core `SchedulerMonitor` filtered to `address-tags:`), **Database** (core `CollectionBrowser` scoped to `module_address-tags_`), **Logs** (core `SystemLogsMonitor` scoped to `tronrelic:address-tags`), **Settings** (source switches, write-only Chainalysis key). Settings sits last because the six before it report state and Settings changes it |
| Scheduler jobs | `address-tags:sync-ofac` (daily), `address-tags:sync-usdt-blacklist` (5 min), `address-tags:verify-frozen` (weekly), `address-tags:sync-stablecoin-scanner` (daily), `address-tags:expire` (hourly at :25, withdraws source elements and hand-added claims past their expiry; see [Observation Times and Expiry](#observation-times-and-expiry)) — all off when `ENABLE_SCHEDULER=false` |
| AI tools | `address-tags-get`, `address-tags-find-by-tag`, `address-tags-list` — read-only, in `ai-tools.ts`. `address-tags-get-ledger`, `address-tags-propose-ledger`, `address-tags-propose-change` — the ledger tools, admin-only, in `buildJudgementAiTools.ts`. All six under provider id `address-tags` |
| Frontend client | `src/frontend/modules/address-tags/api/client.ts` (both surfaces) |
| Frontend read cache | `useAddressTags(address)` — batches every chip's lookup into one `by-address` call, invalidate with `invalidateAddressTags(address)` |
| Frontend editor | `AddressTagsEditor` — freeform comma-separated field, opened from the `TronAddress` chip's wrench menu ("Edit tags", admin only) |
| Severity list | `ADDRESS_TAG_SEVERITIES` in `@/types` (`packages/types/src/address-tags/`), with `getAddressTagSeverity` and `getAddressTagWarnings` — the list deciding which tags are warnings, read by the chip and by the tools module's counterparty check; kept in step with the sources by `__tests__/tag-severity-coverage.test.ts` |
| Frontend selector | `AddressSelector` (`components/ui/AddressSelector`, also `context.ui.AddressSelector`) — the canonical control for *choosing* an address; typeahead over `/suggest`, emits checksum-verified base58 only (`lib/tronAddress.isValidTronAddress`) |

## Why MongoDB

Tags are a mutable CRUD entity set — renamed, deleted, re-created — not an append-only analytics stream. Mongo with a unique `{address, tag}` index and a `{tag, address}` reverse index scales to hundreds of millions of assignments; ClickHouse's asynchronous mutations are wrong for this shape. Analytical projections can be layered downstream later without moving the source of truth.

## Service Contract (`IAddressTagService`)

All methods take and return arrays; single-item calls are one-element arrays. The service validates shape (base58 TRON address, 1–64 char trimmed tag, no commas, at most `ADDRESS_TAG_BATCH_LIMIT` items per batch, 1,000, counted before duplicates are dropped) and trusts caller authorization — gating lives in the HTTP layer. The limit bounds the public `/by-address` read, so it stays on the service. An in-process caller that can name more addresses than that, such as the counterparty check or a chain query tool, calls `getTagsByAddressesInBatches(service, addresses)` from `@/types`, which drops duplicates and sends one call per batch. One oversized call is refused whole, so the caller would get no tags at all.

**Tags may not contain a comma.** The comma is the array delimiter in `?tags=x,y`, so a stored comma-bearing tag would be write-only — `/by-tag` could never return it. `requireTag` rejects it at the one chokepoint every write crosses (create, both sides of rename, delete), so no downstream encoding change is needed.

**Reserved machine-source prefixes.** Tag text starting with `ofac:`, `usdt:`, `chainalysis:`, `exchange:`, `bridge:`, or `dex:` (case-insensitive) is rejected on every human write path via the same `requireTag` chokepoint, so an operator cannot forge a source's assertion. Only `syncSource` writes those prefixes; reads still accept them as lookup values. The first three belong to this module's risk feeds. The last three are `LABEL_TAG_PREFIXES`: they name who an address belongs to and carry no warning.

**`market:` is not reserved.** The `trp-resource-markets` plugin's rental market pipeline publishes `market:<slug>:<role>` under the source id `rental-markets` on the addresses its examiners watch, and an admin or an approved agent proposal may add the same tags by hand, for example for a market the plugin does not track. The slug is the only part of the tag that names the market, so a hand-added tag for an untracked market uses its full domain with hyphens for dots, such as `market:energyexample-app:operator`. A shortened `energyexample` could mean several businesses. A market already tracked or tagged keeps the slug it has. The assignment's `manual` flag and `sources` say which it was. The two claims are separate: the pipeline withdrawing its own leaves a hand-added one live, and deleting a hand-added one leaves the pipeline's. A hand-added one expires only if it was given an expiry; see [Observation Times and Expiry](#observation-times-and-expiry). The prefix is a label, not a risk marker, and earns no warning on the chip. Every address of one market is found with the prefix lookup on `market:<slug>:`, so the pipeline writes no separate market-wide tag. A `market:` tag records an observed association with the market in that role and nothing more. Who owns or controls the address is not known, so the tag says neither that the market owns it nor that it does not. The three AI tools state this in their descriptions, because models otherwise read `market:catfee:pool-wallet` as "CatFee's pool wallet".

| Method | Semantics |
|---|---|
| `createTags(inputs)` | Idempotent batch upsert; existing pairs skipped (though a machine-only document gains the `manual` claim), stored records returned. Each input is a pair with an optional `expiresAfterDays` and `observedAt`, which set, renew, or lift the hand-added claim's expiry; see [Observation Times and Expiry](#observation-times-and-expiry) |
| `getTagsByAddresses(addresses)` | All assignments on the given addresses |
| `getAddressesByTags(tags)` | Reverse lookup by tag values |
| `getAddressesByTagPrefix({prefix, limit?})` | Reverse lookup by the start of a tag, such as `market:catfee:`: live assignments ordered by tag then address, capped by `limit` (default 100, at most 1,000) because a short prefix can match a source's whole holdings. Anchored and literal, so it is a range scan on the `{tag, active, address}` index. End the prefix with its separator, or `market:catfee` also matches `market:catfee-pro:` |
| `getTagsBySource(source)` | Every assignment one machine source currently asserts, whatever the tag text; liveness is the source's own element, not the document's `active` flag. For a source that publishes through `syncSource` to find what it holds before withdrawing what it no longer wants |
| `listTags({prefix?, limit?})` | Distinct tag vocabulary (pickers/autocomplete) |
| `getTagSummary({limit?})` | Counted vocabulary for management surfaces: `tags[]` of `{tag, addresses}` ordered by count then tag text, plus `totalTags`/`totalAddresses`/`totalAssignments`. The totals are not derivable from the rows — an address carrying three tags is counted under all three, and `limit` truncates the rows but never the totals. Two groupings over the live collection, so it is a management read rather than a request-path one |
| `searchTags({search?, limit?, skip?})` | Paged assignment search (one row per `(address, tag)` pair) |
| `searchAddresses({search?, limit?, skip?})` | Paged **address** search: one entry per address with its full tag list; `limit`/`skip` count addresses |
| `updateTags(renames)` | Per-pair `oldTag → newTag`; missing pair skipped; collision with existing `(address, newTag)` collapses the human claim into it. A document carrying source elements is never renamed or deleted — the `manual` claim moves to the destination and the old document keeps its provenance with `manual` cleared. The claim's expiry moves with it, unless a human already claims the destination |
| `deleteTags(pairs)` | Exact-pair delete; a document carrying source elements keeps them and only loses its `manual` claim. Returns the count of documents deleted plus human claims cleared |
| `deleteTagsByTag(tags)` | Removes each tag from every live address carrying it, with the same per-pair rule as `deleteTags`, resolving the pairs itself so a caller never pages and batches them. Refuses a reserved prefix. Returns `IAddressTagDeleteByTagResult`: the cleaned tags, `matched` live pairs, `deleted` (documents removed plus claims cleared), `retained` (matched pairs still live afterwards because a machine source still asserts them, so `matched - retained` is how many actually lost the tag), and the `addresses` touched |
| `syncSource(source, assertions, mode, withdrawn?)` | Machine-source reconcile — the only writer of `sources` elements, and it only touches elements matching its own source id. `snapshot` diffs against held state and soft-withdraws the missing (refusing a fetch smaller than half the current holdings); `delta` applies only the given additions and revocations. Invalid assertions are counted `rejected` and skipped. An assertion may carry `observedAt` and `expiresAfterDays`; one whose newest observation is already past its expiry is counted `expired` and not applied, and its live element is withdrawn. See [Observation Times and Expiry](#observation-times-and-expiry) |
| `expireSources(now?)` | Not on the interface; the `address-tags:expire` job calls it. Soft-withdraws every live source element whose `observedAt` plus `expiresAfterDays` has passed, logging each as `Address tag expired`, and returns how many |
| `expireManualClaims(now?)` | Not on the interface; the same job calls it. Removes every hand-added claim whose expiry has passed, as `deleteTags` would, logging each as `Address tag expired` with the source `manual`, and returns how many |
| `syncDefinitions(source, definitions)` | Replaces everything one machine source says its tags mean (`IAddressTagDefinition`: `{ tag, meaning }`, meaning at most 500 characters). A stored definition the batch leaves out is deleted, and other sources' definitions are untouched. A bad entry, or a second definition of one tag, is counted `rejected` and skipped. Returns `IAddressTagDefinitionSyncResult` |
| `getTagDefinitions(tags)` | Every stored definition of the given tags, each naming its `source`. A reader shows a meaning only beside an assignment that source still asserts, so a human-typed tag never borrows a machine source's meaning |

**Tag definitions.** A tag's text is short, and readers misread it: models took `market:catfee:pool-wallet` to mean "CatFee's pool wallet". So a machine source states what each of its tags means, once per tag text, and the AI tools return that meaning beside the tag. The definitions live in their own collection rather than on each assignment, because one sentence explains every address carrying the tag and rewording it should be one write. `AddressTagDefinitionStore` (`services/AddressTagDefinitionStore.ts`) stores them; the service validates every definition first through the same `requireTag` as everything else. Definition document: `{ source, tag, meaning, createdAt, updatedAt }`, indexes `{source:1, tag:1}` unique and `{tag:1, source:1}`. No source but `rental-markets` writes definitions yet.

Storage document: `{ address, tag, createdAt, updatedAt, manual, manualExpiry?, active, sources[] }`, where `manual` records a human claim, `manualExpiry` holds that claim's `{ observedAt, expiresAfterDays }` when it has an expiry, `sources[]` holds per-source `{ id, ref?, url?, observedAt, expiresAfterDays?, withdrawnAt? }` elements (withdrawal is soft — elements stay for audit), and `active` is denormalized liveness recomputed on every write (`manual`, or any source element not withdrawn). Indexes: `{address:1, tag:1}` unique, `{tag:1, active:1, address:1}`, `{'sources.id':1, address:1}` (multikey), `{'sources.expiresAfterDays':1}` and `{'manualExpiry.expiresAfterDays':1}` (both sparse, for the expiry sweeps).

## Observation Times and Expiry

An element's `observedAt` is the time of the newest evidence its source has seen that the assertion is true. For a feed, that is the fetch that found the address still listed, so an assertion with no `observedAt` is stamped with the time of the write. A source that re-asserts from its own stored state rather than from a fresh look at the world must pass the date of the evidence it holds, or every tag it repeats would read as newly observed. The `trp-resource-markets` plugin is such a source: it sends the time of the newest transaction its examiner accepted for the address.

The date never moves backwards on a live element: `syncSource` keeps the newer of the stored date and the assertion's. A withdrawn element being asserted again takes the assertion's date, because the earlier date belonged to a claim that ended. An `observedAt` more than five minutes in the future is rejected, since it would keep the tag from ever expiring.

A source may set `expiresAfterDays` (a whole number from 1 to 3650) on each assertion. Every assertion states the source's current setting, so leaving it out clears an expiry stored earlier, and the feeds in this module set none. The hourly `address-tags:expire` job soft-withdraws each live element whose `observedAt` plus its expiry has passed, writing one `Address tag expired` info entry per tag with the address, tag, source, `observedAt`, and expiry. The job is not gated on any source's switch, because switching a source off must not stop its old tags ageing out. A human claim or another source on the same pair keeps the tag live, and new evidence from the source brings it back.

`syncSource` applies the same rule as the sweep, so an assertion carrying an old date cannot bring an expired tag back: it is counted `expired`, and a live element it names is withdrawn and logged the same way.

**A hand-added tag may expire too.** Expiry is a feature of this module for any tag, whatever its text; no prefix or role implies one. The caller of `createTags`, the admin page, or an agent's proposal states it, and the rules live in `services/requireManualExpiry.ts`:

| `expiresAfterDays` | A new tag | A tag already added by hand |
|---|---|---|
| Left out | Never expires | Keeps the expiry it has |
| A number, 1 to `ADDRESS_TAG_MAX_EXPIRY_DAYS` (3650) | Expires that many days after `observedAt` | Expiry set or renewed; `observedAt` keeps the newer of the two dates |
| `null` | Never expires | Expiry removed |

`observedAt` is when the evidence behind the tag was seen, and defaults to now. It is refused without a number of days. An expiry that has already passed is refused, and one bad input refuses the whole batch. The expiry belongs to the human claim alone, so it goes when the claim is deleted, and a machine source on the same pair keeps the tag live after the claim expires. Tags stored before this field existed have no `manualExpiry` and never expire, so there is no migration.

On the Tags tab, the create form takes a number of days, a chip shows the date its hand-added claim expires, and editing a chip changes it. The edit field counts days from today and starts at the days left. It appears only on hand-added tags, because saving an expiry on a machine source's tag would add a human claim.

**Mutation log lines.** Each human write logs one info entry per call under `tronrelic:address-tags`, so `/system/logs` and the Logs tab show what changed and who changed it without a database diff. Logs are deleted after the platform's retention period; the permanent record is the address's ledger, described under [Recorded Tag Changes](#recorded-tag-changes). The context carries `actor`, `requested`, and a `changes` array with one entry per instruction, each naming its `outcome`:

| Message | Outcomes | Detail per entry |
|---|---|---|
| `Address tags created` | `created`, `claimed` (a machine-only document gained the human claim), `expiry-changed`, `unchanged` | `address`, `tag`, `previous` claim flags (null when new), the `manual`/`active` written, `manualExpiry` after the write (null when it never expires), `createdAt`, existing `sources` |
| `Address tags renamed` | `renamed` (in place), `claim-moved`, `skipped-missing`, `skipped-same` | `address`, `oldTag`, `newTag`, `createdAt`; for `claim-moved` also `destinationExisted`, `destinationSources`, `oldDocument` (`deleted`/`kept`), `oldDocumentActive`, `oldDocumentSources` |
| `Address tags deleted` | `deleted`, `claim-cleared`, `no-human-claim`, `not-found` | `address`, `tag`, `createdAt`, `active` after the write, `sources`; the context also carries the `deleted` count the call returns |
| `Address tags deleted everywhere` | The same four outcomes, one entry per live pair the tags matched | As above; the context carries the `tags` asked for, `matched`, `deleted`, and `retained`, so a tag-wide retirement reads as one action rather than a run of pair deletes |

`actor` comes from the optional last argument of `createTags`, `updateTags`, and `deleteTags`. The admin controller passes `actorFromAdminRequest(req).id`, which is the signed-in admin's Better Auth user id, or `system:service-token` when the request used `ADMIN_API_TOKEN`. A caller that passes nothing is logged as `unattributed`. `syncSource` logs its own counts as `Source reconcile applied`.

**Liveness filter.** Every read path (`getTagsByAddresses`, `getAddressesByTags`, `listTags`, `searchTags`, `searchAddresses`, and `/suggest` through the last of those) filters on `active: true`, so a withdrawn machine tag stays stored for audit but never surfaces. Documents written before the provenance fields existed fail that equality, which is why the `module:address-tags:001_add_provenance_fields` migration (run from `/system/database`) must be executed **immediately after deploying this code** — until it runs, pre-existing tags are invisible on every surface, and module `init()` logs an error naming the migration so that state is diagnosable rather than looking like an empty collection.

## REST Endpoints

Public surface (per-IP rate limit of 120 requests a minute; no login). These reads are public so that a visitor without an account sees an address's sanctions or freeze warning before sending funds to it. Do not put a mount-level login gate back on them; the module lifecycle test asserts there is none.

| Route | Purpose |
|---|---|
| `GET /api/address-tags/by-address?addresses=a,b` | Tags for addresses |
| `GET /api/address-tags/tags?prefix=&limit=` | Distinct vocabulary |
| `GET /api/address-tags/suggest?search=&limit=` | Typeahead for `AddressSelector`: whole addresses (with full tag lists) matching address *or* tag text |

Login-gated read (`requireLogin` on the route itself, inside the same mount and rate limit):

| Route | Purpose |
|---|---|
| `GET /api/address-tags/by-tag?tags=x,y` | Addresses for tags. Kept behind a login because `getAddressesByTags` returns every live assignment of the asked-for tags with no page size, so one request for `usdt:frozen` would read and send the whole freeze set, and the per-IP request limit does not bound the work inside one request. No frontend surface calls it; the in-process reverse-lookup callers (the `address-tags-find-by-tag` AI tool, `AddressTagLookup`, the verify pass) go through the service. The module lifecycle test asserts the gate is on this route |

Admin surface (`createAdminRateLimiter` + `requireAdmin`; admin-group session or `ADMIN_API_TOKEN`):

| Route | Body | Purpose |
|---|---|---|
| `GET /tags?search=&limit=&skip=` | — | Paged assignment search |
| `GET /summary?limit=` | — | Counted vocabulary and collection totals; response is `{ summary: IAddressTagSummary }`. Admin rather than public on purpose: a count per tag describes the whole collection, and would tell any visitor how many addresses the deployment holds under `ofac:sdn` without their having to find one |
| `GET /addresses?search=&limit=&skip=` | — | Paged address search; response is `{ addresses: IAddressTagGroup[] }` |
| `POST /tags` | `{ tags: IAddressTagCreateInput[] }`, `observedAt` as an ISO string | Create, or change the expiry of a tag already added by hand |
| `PATCH /tags` | `{ renames: IAddressTagRename[] }` | Rename |
| `POST /tags/delete` | `{ tags: IAddressTagPair[] }` | Delete (POST because the operation carries a body) |
| `POST /tags/delete-by-tag` | `{ tags: string[] }` | Delete each tag from every address carrying it; response is `IAddressTagDeleteByTagResult`. Backs the Tags tab's "Delete tag everywhere" action |
| `GET /sources` | — | Per-source ingestion status: last run, last error, cursor, last reconcile counts |
| `POST /sources/:id/run` | — | Run one scheduled source now (testing/recovery; ignores the enable switch; awaits the run) |
| `POST /screen` | `{ address }` | Screen one address through Chainalysis on demand |
| `GET /settings` | — | Ingestion settings; reports whether a Chainalysis key is configured and its last four characters — never the key |
| `PUT /settings` | `{ chainalysis?, sources? }` | Write ingestion settings, including the write-only key |
| `GET /judgements?address=&tag=&limit=&skip=` | — | One page of an address's judgement ledger, newest first, rejected proposals included; response is `{ page: IAddressTagJudgementPage }` |
| `POST /judgements` | `IAddressTagJudgementInput` | Append a judgement as the requesting admin; response is `{ judgement }` with 201. There is no route that edits or deletes one |

Validation failures return 400 with the service's message; a run already in flight returns 409; other failures 500.

## Machine Sources

Four ingestion sources assert reserved-prefix tags with a citation (`ref`/`url`) behind every claim. They are run by `TagIngestionService` (`services/tag-ingestion.service.ts`), which loads the stored cursor, hands the source's output to `syncSource`, and persists the outcome — advancing the cursor only after a successful reconcile so a failed run retries the same window.

| Source | Mode | Tag | Job | Cadence |
|---|---|---|---|---|
| `ofac-sdn` | snapshot | `ofac:sdn` | `address-tags:sync-ofac` | Daily 06:00 UTC |
| `usdt-blacklist` | delta | `usdt:frozen` | `address-tags:sync-usdt-blacklist` | Every 5 min |
| `usdt-blacklist` (verify) | — | `usdt:frozen` | `address-tags:verify-frozen` | Weekly Mon 04:00 UTC — re-checks every held freeze against `isBlackListed` contract state |
| `stablecoin-scanner` | delta, additions only | `exchange:<slug>`, `bridge:<slug>`, `dex:<slug>` | `address-tags:sync-stablecoin-scanner` | Daily 15:00 UTC |
| `chainalysis` | lookup | `chainalysis:sanctioned` | none | Admin-requested only (`POST /screen`) |

**Kill switches.** `ENABLE_SCHEDULER=false` (or a null scheduler dependency) disables all scheduled ingestion. Each source also has a runtime switch, edited from the Settings tab and consulted per tick, so flipping one needs no restart. Chainalysis defaults off and additionally requires an API key; because a lookup source has no scheduled runs, its switch gates the screening capability itself — `POST /screen` refuses with 400 while the switch is off.

**Configuration is module key-value config, not `.env`** — stored via `IDatabaseService` `get()`/`set()` under an `address-tags.` key prefix (the KV analog of the `module_{id}_*` collection convention), so an operator can paste a key or flip a switch and the next run picks it up without a redeploy. Keys: `address-tags.chainalysis.apiKey` (write-only over HTTP; readable to an admin through the `/system/database` collection browser, an accepted consequence of storing it in MongoDB — note that the module's own Database tab is scoped to `module_address-tags_` and so does not show the shared `_kv` collection these keys live in), `address-tags.chainalysis.enabled`, `address-tags.sources.<id>.enabled`, `address-tags.sources.<id>.cursor`, `address-tags.sources.<id>.state`, `address-tags.sources.<id>.verify`.

### Stablecoin Scanner

The `stablecoin-scanner` source names the main TRON wallets and contracts of exchanges, bridges, and decentralized exchanges (DEXes), read from the public API of [ACHIVX's Stablecoin Scanner](https://stablescan.achivx.com/tron). The slug is the scanner's own, so Binance is `exchange:binance`. The attribution is the scanner's and TronRelic has not checked it. Each tag's `ref` gives the address's role and says when the scanner inferred the address from on-chain activity, and its `url` is the scanner's page for the address.

**It never removes a tag.** An address that leaves the scanner's list keeps its tag, and its `observedAt` stops advancing, which is how to find one that is out of date. The Tags tab cannot remove a machine source's tag, so an admin deletes the record on the Database tab. If the scanner still lists the address, the next run adds the tag again.

**It skips an entity listing more than 500 main addresses on TRON** (`MAX_ENTITY_ADDRESSES`). The published lists of OKX, CoinDCX, Digital X, and WazirX run from 990 addresses to about 297,000 and appear to include customer deposit addresses. The deposit addresses the scanner derives itself are never requested. Derivatives venues are not imported.

One failed request fails the whole run, and the error shows on the Sources tab. The API needs no key, allows 1,200 requests a minute, and is asked about 90 times a run. Its [terms](https://stablescan.achivx.com/terms#api) allow storing and publishing the results, and ask for credit without requiring it.

## Candidate Sources

These lists publish TRON addresses and are not ingested yet. The counts are the unique TRON addresses found in each list on 2026-12-07. Lists grow and shrink, so count again before building a source.

| List | Publisher | TRON addresses | Where the address sits | Access |
|---|---|---|---|---|
| Israel Sanctioned Crypto Wallets | NBCTF (National Bureau for Counter Terror Financing, part of Israel's Ministry of Defense) | 590 of 1,437 entries | One wallet per entry | JSON from the site's content API, `https://nbctf.mod.gov.il/umbraco/delivery/api/v2/content?filter=contentType:cryptocurrencyWallet`. The human-readable list is at `https://nbctf.mod.gov.il/en/sanctions/` |
| UK Sanctions List | FCDO (the UK Foreign Office), whose list replaced the OFSI Consolidated List | 49 | Free text in a designation's `OtherInformation` element, such as `USDT: T…` | `https://sanctionslist.fcdo.gov.uk/docs/UK-Sanctions-List.xml`, about 22 MB |
| EU Financial Sanctions Files (FSF) | European Commission | 3 | Free text in a `remark` element, such as `TRX: T…` or `Known blockchain wallet addresses: T…` | `https://webgate.ec.europa.eu/fsd/fsf/public/files/xmlFullSanctionsList_1_1/content?token=dG9rZW4tMjAxNw`, about 26 MB and slow to download |
| OpenSanctions | OpenSanctions, an aggregator of official lists | All of the above, among 14,132 crypto addresses on every chain | A dedicated field on each `CryptoWallet` entity | Bulk CSV and JSON at `data.opensanctions.org`. The NBCTF copy is the `il_mod_crypto` dataset |

**NBCTF.** An entry is an administrative seizure order, most often issued under Israel's 2016 counter-terrorism law, and not a sanctions designation. Give it its own tag, such as `nbctf:seized`, and warning text that says the wallet was seized, rather than reusing `ofac:sdn`. The site uses scraping protection, and OpenSanctions updates its copy by hand for that reason. Whether the content API answers a request from a server has not been tested. The 590 count was taken from OpenSanctions' copy.

**UK and EU.** Neither list has a field for a wallet address, so a source has to pull addresses out of prose. Match the base58 pattern and then confirm the checksum, because a free-text match can pick up a string that only looks like an address. Expect one entry to list addresses on several chains in a single string. One extractor can serve both lists. The EU list's three addresses do not justify a source of their own, so add it only alongside the UK source.

**OpenSanctions.** The free data is published under CC BY-NC 4.0 (Creative Commons Attribution-NonCommercial), and any use inside a for-profit business needs a paid licence. OpenSanctions' commercial FAQ says that loading the bulk data into a database that serves customers needs its reseller licence, which is priced on request. That is what a snapshot source here would do, since this module stores tags in its own collection and serves them to anonymous visitors. The Screening API, sold as prepaid credits, lets a customer store and display individual results in its own product but forbids making substantial parts of the collection public (sections 7.2 and 7.3 of its API terms). It therefore fits a per-address lookup source like `chainalysis`, not a feed.

Adding any of these follows the rule in [Warning Tags](#warning-tags): a reserved prefix, a severity entry, and the tag constant in the coverage test.

## Tag Summary Panel

The Tags tab leads with a summary of the vocabulary: distinct tags, tagged addresses, and total assignments, then every tag with the number of addresses carrying it as a sorted bar list. The table underneath answers "what is this address labelled as"; nothing answered the reverse — which labels the deployment actually uses and how heavily — so a tag that was a misspelling of an existing one, or a category nobody had used since it was created, stayed invisible until someone scrolled past it.

The form is a sorted bar list rather than a tag cloud because a cloud encodes the count as type size, which reads as emphasis and cannot be compared across two tags that are not adjacent. The bars share one hue: there is a single measure here, and a colour per tag would imply an identity the data does not carry.

Every row is also a filter. Clicking one commits its tag as the table's search term, and clicking the selected row clears it. That is why the panel sits above the table rather than on a tab of its own — the counts are how an operator picks what to look at next, and a count is only useful if the rows behind it are one click away. `AddressTagsManager` owns the search term for both, so the highlighted row and the visible rows cannot disagree, and it bumps a token after every mutation so the counts refetch rather than describing the collection as it was before the edit.

What a click hands over is a search term, not an exact-tag query, because the substring search is the table's only filter. Clicking `whale` can therefore also list an address tagged `whale-watch`, and the table can show more rows than the count on the row that was clicked. A row's number is the addresses carrying that exact tag, which is what `getTagSummary` returns; it is not a prediction of how many rows the table will render.

While the filter names a tag the vocabulary lists, the panel's footer also offers **Delete tag everywhere**, which retires that tag from every address carrying it through `POST /tags/delete-by-tag` after the shared confirmation dialog. It sits beside the filter rather than on each row because a row is already a button, and because an operator should be looking at the addresses a tag is on before removing it from all of them. The server resolves the pairs, so the action is one audited call however many addresses are involved, and it follows the pair-wise rule: an address a machine source also tags keeps the source's claim, and the toast says how many did.

## Schedules, Database, and Logs Tabs

Any component owning a scheduler job or a collection surfaces both on its own admin page, and every component with an admin page surfaces its log entries. This module owns five jobs and five collections. Without those tabs an operator looking into stale sanctions data leaves for `/system/scheduler`, `/system/database`, or `/system/logs`, loses the page they were on, and then picks this module's rows back out of the whole deployment's inventory.

None of the three tabs is furniture this module wrote. **Schedules** is core's `SchedulerMonitor` with a `jobFilter` predicate testing the `address-tags:` name prefix, so an ingestion job added later appears without a UI change; a fixed list of names would quietly show fewer jobs than the tab promises. **Database** is core's `CollectionBrowser` with `prefix="module_address-tags_"`, which the API filters server-side, so the panel never receives another component's inventory. **Logs** is core's `SystemLogsMonitor` with `service="tronrelic:address-tags"`, the name the log store gives entries written through the module's `logger.child({ module: 'address-tags' })`. That covers the mutation log lines above, every `Source reconcile applied` entry, and the scheduler's own failure entry for each ingestion job, because the module passes its logger to `scheduler.register`. Reusing the core components means the authority behind each tab is the one `/system` uses, and an edit made in either place cannot drift from the other.

Both browsers allow edits and deletes. That is safe here because a tag document is a standalone `(address, tag)` row nothing else derives from. Prefer the Tags tab for ordinary work, since it goes through `AddressTagService` and keeps `active` consistent with `manual` and `sources[]`; treat the browser as the escape hatch for a document that surface cannot reach, such as one still missing its provenance fields before the `001_add_provenance_fields` migration runs.

The browser can also edit or delete a judgement, which is the one way to change the ledger after the fact. That is deliberate: the module itself only appends, and the browser is the admin's escape hatch for an entry that must go, such as one quoting a secret. Nothing in the ledger records such an edit, so use it only for that kind of case and revise ordinary mistakes with a superseding entry instead.

The frontend repeats the job prefix and the collection prefix as literals, because frontend code cannot import backend code. The module lifecycle test asserts every registered job name starts with `address-tags:`, which is what keeps the two copies of that literal honest.

**Safety properties.** `syncSource` is the only writer of `sources[]` elements and touches only its own source's; the snapshot floor refuses a fetch smaller than half the current holdings so a truncated download can never mass-withdraw; withdrawal is soft (`withdrawnAt` stamped, document kept for audit); invalid feed rows are counted `rejected` and skipped rather than failing the batch; a failed verify call draws no conclusion.

## Where Tags Surface

Every address on the site renders through the canonical `TronAddress` chip
(`src/frontend/components/ui/TronAddress/`), so that chip is the module's primary
consumer: it appends an address's tags to its hover tooltip — `T…abcd (exchange,
hot-wallet)` — marks a tagged address with a dotted underline so it is
distinguishable before hover, and offers "Edit tags" in its wrench menu, which
opens `AddressTagsEditor` in the core modal. The underline is a text decoration
rather than a badge or chip because tags resolve client-side after hydration,
and any signal that changed the chip's box would reflow every dense table on the
page a beat after it painted. Reads go through `useAddressTags`, one
process-wide cache that coalesces a page's chips into a single request. Reads are
public, so anonymous visitors see tags and warning markers too; tags are treated
as an absent enhancement only when the lookup fails. The edit item is gated on `admin` group
membership because every mutation route is `requireAdmin` — widening it would
only surface a 403 after the operator typed.

### Warning Tags

A tag that means "do not transact" gets a stronger treatment than the underline.
When an address carries `ofac:sdn`, `chainalysis:sanctioned`, or `usdt:frozen`,
the chip renders a danger-coloured triangle ahead of the address, with the
reason in its tooltip and in its screen-reader label. The underline says only
that an address is annotated; it cannot distinguish a sanctions listing from
`exchange`, and that distinction has to be readable before the operator acts.

That marker is the one signal on the chip that occupies layout, so a flagged row
does shift slightly when its tags resolve. The alternative, reserving the icon's
width on every chip, taxes every address on the site to spare the rare one, and
only three tags classify.

Which tags earn the marker is decided by `ADDRESS_TAG_SEVERITIES` in
`packages/types/src/address-tags/`. It lives in `@/types` rather than the
frontend because the tools module's counterparty check uses the same list to
decide which counterparties count as flagged. It is an explicit list,
not a rule over the reserved prefixes: those
prefixes mean "written by a machine source", and not every source is a risk
feed: the `exchange:`, `bridge:`, and `dex:` prefixes are reserved too, and their
tags must show no warning. The cost of listing them is the
opposite failure — a new source tag nobody classifies renders with no warning at
all — so `__tests__/tag-severity-coverage.test.ts` imports the sources' own
`OFAC_TAG`, `USDT_TAG`, and `CHAINALYSIS_TAG` constants and fails when the two
sets disagree in either direction. It also cross-checks that list against
`RESERVED_TAG_PREFIXES`, which is the closest thing production has to an
inventory of ingestion sources: a source has to extend that constant or an
operator could forge its assertions, so a source added under a new prefix fails
this test even if nobody remembers it exists. **Adding a risk source means
adding its tag constant to that test and an entry to that list.** A source whose
tags only name an address adds its prefix to `LABEL_TAG_PREFIXES` instead, and
the test then requires that no such tag carries a warning. A source whose tags a
person may also add by hand, as with `market:`, reserves no prefix, so none of
this applies to it.

The cross-check narrows the gap without closing it. A future source reusing an
already-reserved prefix — `ofac:blocked`, say — still passes unnoticed. Closing
that means giving `ITagSource` an asserted-tags field and registering sources
from a descriptor the test can import without constructing them, which is a
production change rather than a test one.

Where `TronAddress` renders an address, `AddressSelector` *chooses* one. It is
the module's second frontend consumer and the reason `/suggest` exists: typed
text matches address text and tag text alike, and each suggestion shows its
tags so an operator can pick "the exchange hot wallet" without recognising
base58. It emits only checksum-verified addresses, so consumers never
re-validate — note that bar is stricter than this service's own
`requireAddress`, which is shape-only, so the API still accepts a
checksum-invalid address from a non-selector caller.
The lookup is public, so anonymous visitors get suggestions too. When it fails,
the control degrades to a plain input that still accepts a pasted address — the
same "tags are an absent enhancement" rule the chip follows.

## Judgement Ledger

Every address has an append-only ledger holding two kinds of entry: an automatic record of each change to its tags, described under [Recorded Tag Changes](#recorded-tag-changes), and judgements, the reasons its tags were added, removed, left alone, or disputed. A change does not explain itself, so without the judgements one investigator adds a tag on a weak signal, the next removes it on the same signal read the other way, and the tag flips back and forth. With it, the next investigator, usually an AI agent, reads what was already decided and on what evidence, and reverses a decision only when it has evidence the earlier entry did not consider.

That rule is **advisory**. The ledger refuses a malformed entry but never one that contradicts an earlier decision. The rule reaches agents through `NO_OSCILLATION_RULE`, which every judgement tool's description states: read the standing entries first, compare evidence references, and when reversing, name the revised entries in `supersedes` and say what is new.

The ledger is **admin-only**. It is not on the `'address-tags'` registry service, its REST routes are on the admin router only, and its tools fail the MCP safety floor, so `/mcp` offers them only to a user group an admin has allowed restricted tools. The module lifecycle test asserts the routes are absent from the public router.

### Recorded Tag Changes

The tags collection keeps only the current state. A rename overwrites the old text, and a hand-added tag that is deleted or expires has its document removed. So `AddressTagService` records every change in the address's ledger, through the `IAddressTagChangeRecorder` it is given, straight after the write. The entry has `decision: 'change'`, a generated sentence in `reasoning`, no `confidence`, and a `change` object:

| `change` field | Meaning |
|---|---|
| `kind` | `added` (including a withdrawn claim that came back), `removed`, `renamed`, `expired`, or `expiry-changed` (hand-added tags only) |
| `tag`, `previousTag` | The tag, and for a rename the text before it. A rename is filed under both texts, so the `tag` filter finds it by either |
| `claim` | `manual`, or the id of the machine source whose claim changed |
| `stillLive` | For a claim that ended, whether another claim still keeps the tag on the address |
| `expiry`, `previousExpiry` | The claim's expiry after an `added` or `expiry-changed` entry, and the one it replaced. An `expired` hand-added claim also carries its expiry |

`author` is the admin who made the change, or `{ kind: 'system' }` with the machine source's id or `system:expiry`. An approved proposal leaves two entries: the change, made by the curator, and the agent's judgement.

Not recorded: a source confirming a tag it already holds, or changing the citation or expiry on one, since a feed repeats its whole list on every run; and any edit made through the Database tab or `/system/database`, which bypasses the service. Changes made before this record existed are not in it either.

A change entry is a fact and not a decision, so it cannot be named in `supersedes`, never has a standing, and cannot be written through `appendJudgement`. If the ledger write fails, the tag change stands, and an `Address tag changed but the change was not recorded in its ledger` error entry on the Logs tab carries the whole change.

### Entries

The rest of this section describes judgements. `AddressTagJudgementLedger` (`services/AddressTagJudgementLedger.ts`) validates every entry and stores it through `AddressTagJudgementStore`, which has methods to insert and read and none to update or delete. A test pins that method list.

| Field | Meaning |
|---|---|
| `decision` | `assert` (the tags belong), `withdraw` (they do not), `hedge` (the evidence does not settle it), `challenge` (disputes an earlier entry or a current tag without settling it), `note` (about the address, no tag decision). `assert` and `withdraw` must name at least one tag |
| `tags` | The tags the decision is about, at most 20, checked by the same `requireTagText` as every tag write. Reserved prefixes such as `ofac:` are allowed, since reasoning about a machine tag is worth recording even though only its source changes it |
| `reasoning` | 1 to 4,000 characters of facts about the address: what it was seen doing, when, and with whom. Disclaimers, values another field holds, and remarks about tags or proposals do not belong in it. Both propose tools state this through `ENTRY_WRITING_RULE` |
| `evidence[]` | At most 20 `{ kind, ref, note? }`. A `transaction` ref must be a 64-character hex hash and is stored lower-cased; an `address` ref is checksum-verified and stored in base58; a `url` ref must be http or https; `other` is free text. Normalizing the refs lets a later reader tell whether its evidence is the same |
| `confidence` | `low`, `medium`, or `high` |
| `supersedes` | Ids of earlier entries on the same address this one revises, at most 20. An id that does not exist on that address is refused |
| `author` | `{ kind, id, trigger? }`, set by the calling code and never from the request body or the model's input. An admin is `actorFromAdminRequest(req).id`; an agent is the run's end user id, or `system:ai-agent` for a run with none, with the tool call's trigger path |
| `proposal` | Present when the entry came from an agent's proposal a curator decided: `{ id, action, outcome, decidedBy }`, with `action` one of `add`, `remove`, or `record` for an entry proposed on its own, and `outcome` one of `approved`, `rejected`, or `lapsed` (an add approved after its expiry had passed, so no tag was written) |

An entry is **standing** until a later entry lists it in `supersedes`. An entry from a **rejected** or **lapsed** tag-change proposal is the exception: it keeps its `supersedes` list, which records what the agent asked to revise, but it supersedes nothing, because the curator declined that revision or, for a lapsed one, no tag was written.

**Ledger reads leave out entries from rejected proposals.** A rejection means an admin judged the entry inappropriate, so its reasoning is not part of the address's history, and it is not evidence for or against the claim. Do not confuse it with an entry that retracts a claim: a finding that a tag is false, or was removed for a reason, is recorded as its own `withdraw`, `challenge`, or `note` entry and is always returned. `getJudgements` returns rejected entries only with `includeRejected: true`, and `total` counts only what the query can return. The admin route always passes it, so the Judgements tab still shows them, labelled, for audit.

Reads return `supersededBy`, a map from each superseded entry on the page to the entries revising it, computed across the whole ledger so a revision on another page still counts. Document: the fields above plus `id` (UUID) and `createdAt`. Indexes: `{id:1}` unique, `{address:1, createdAt:-1}`, `{address:1, tags:1, createdAt:-1}`, `{address:1, supersedes:1}`. Each append logs `Address tag judgement recorded` under `tronrelic:address-tags`.

### Tools

| Tool | Class | Default | Does |
|---|---|---|---|
| `address-tags-get-ledger` | read, `secret`, surfaces untrusted content | Enabled | One page of an address's ledger, recorded tag changes included, with `standing` and `supersededBy` on each judgement. Leaves out rejected proposals unless `includeRejected` is true, and then marks them `standing: false`. `secret` is what keeps it off ordinary MCP groups; the untrusted-content flag wraps the result, since agents write entries after reading outside text |
| `address-tags-propose-ledger` | write, reversible, `forcesCuratorReview` | Enabled | Proposes an entry that changes no tag, held for a curator as described under [Proposed Ledger Entries](#proposed-ledger-entries). For MCP use, an admin grants it to a group with restricted tools allowed on `/system/mcp` |
| `address-tags-propose-change` | write, reversible, `forcesCuratorReview` | Enabled | Proposes adding or removing one hand-added tag with its judgement, held for a curator as below |

### Proposed Tag Changes

The propose tool validates the judgement, refuses a change that would do nothing (adding a hand-added tag the address already has with the same expiry and no newer evidence, or removing one it lacks), refuses reserved-prefix tags (propose a `challenge` ledger entry instead), and refuses once 20 proposals are waiting. It stores the proposal in `module_address-tags_tag-change-proposals` and holds `{ proposalId }` in the curation queue under `address-tags:tag-change` (`services/createTagChangeCurationType.ts`). Nothing reaches the ledger yet.

An agent may propose an expiry on any added tag with `expiresAfterDays` and `observedAt`. Both are required together, so an agent cannot renew a tag without dating newer evidence. A proposal with neither asks for a tag that never expires, and approving it lifts any expiry the tag has. A proposal approved after its own expiry has passed adds no tag; the queue says so on the item, the approval logs a warning, and the judgement is recorded with `proposal.outcome: 'lapsed'`.

At `/system/curation` the item shows the proposed change, when the tag would expire, the reasoning, the evidence, and the path of the address's Judgements tab (shown as text, since the queue renders detail values as text). Approving applies the change through `createTags` or `deleteTags` as the curator and appends the agent's judgement with `proposal.outcome: 'approved'`. Rejecting changes no tag. The judgement is stored marked `rejected`, for audit only, and ledger reads leave it out by default. A curator who wants later investigators to know that the claim is false, and why, appends a judgement on the Judgements tab.

Curation records the decision before calling `applyEdit` and does not roll it back, so `applyEdit` is safe to repeat. It claims the proposal atomically, and a repeat that finds the proposal decided the same way with no `judgementId` finishes the work. Core itself never repeats it: a decided queue item is terminal and no admin action re-commits it, so a failure partway leaves a proposal decided with no `judgementId`. The module logs `Curation decision on an address tag change failed partway` as an error naming the proposal, and an operator finishes it by hand on `/system/address-tags` from that Logs tab entry. A crash between the append and `recordJudgement` can leave a duplicate entry on the next attempt; that window is accepted. A hold that fails leaves the proposal `abandoned` under `system:hold-failed` instead of `proposed`, so a proposal no curator can see stops counting toward the limit of 20. That write only applies to a proposal still `proposed`, so a hold that failed after its queue item landed and was decided keeps its decision, and an abandoned proposal whose queue item did land can still be decided. Proposal document: `{ id, address, tag, action, expiry?, judgement, proposer, status, createdAt, decidedAt?, decidedBy?, judgementId? }`, with `status` one of `proposed`, `approved`, `rejected`, or `abandoned`, indexes `{id:1}` unique and `{status:1, createdAt:-1}`.

### Proposed Ledger Entries

No agent writes to the ledger directly. `address-tags-propose-ledger` validates an entry as the ledger would, refuses once 20 are waiting, stores it in `module_address-tags_ledger-proposals`, and holds `{ proposalId }` under `address-tags:ledger-entry` (`services/createLedgerEntryCurationType.ts`). Approving appends the entry with the agent as its author and `proposal: { action: 'record', outcome: 'approved', decidedBy }`. **Rejecting writes nothing to the ledger.** The rejected proposal stays in its collection for audit. An admin still writes entries directly on the Judgements tab.

Both kinds of proposal share `AddressTagProposalStore`, which owns the states, the atomic claim, and the abandoned-hold rule described above, and `describeProposedJudgement`, which builds the queue fields they have in common.

## AI Tools

`ai-tools.ts` registers three read-only tools on the core `'ai-tools'` registry from `run()`, watching for the registry because the AI tools module publishes it later in startup. They read through the same service as every other surface, so their results match the admin page and the REST reads.

| Tool | Reads | Returns |
|---|---|---|
| `address-tags-get` | `getTagsByAddresses`, `getTagDefinitions` | The live tags on 1 to 100 checksum-verified addresses, each with `manual`, `manualExpiresAt` when that claim expires, the machine sources still asserting it (`source`, `ref`, `url`, `observedAt`, `expiresAt`), and `meaning` when one of those sources has defined the tag. An untagged address comes back with an empty list |
| `address-tags-find-by-tag` | `getAddressesByTags` or `getAddressesByTagPrefix`, `getTagDefinitions` | The addresses carrying any of 1 to 10 exact tags (`tags`), or any tag starting with `prefix`, exactly one of the two; grouped by address, sorted, and capped at 500 with `totalAddresses` and `truncated`, each tag with `meaning` as above. A prefix lookup reads at most 1,000 assignments and sets `assignmentsCapped` when it reaches that, since `totalAddresses` then counts only what was read |
| `address-tags-list` | `listTags` | Distinct tag text, optionally by case-sensitive prefix such as `token:`, capped at 999 so the one-extra probe that sets `truncated` stays under the service's 1,000 ceiling |

A failed definition read is logged and answered without meanings, because a meaning adds to a tag and must not cost a sanctions lookup its answer. The chain query tools attach the same meanings to their responses as `tagMeanings`, through `AddressTagLookup` in the blockchain module. That map holds one meaning per tag text and cannot say which address it belongs to, so a tag gets a meaning there only when one source asserts it on every address in the response.

The same watch also registers the three ledger tools, described in [Judgement Ledger](#judgement-ledger).

All three tag tools declare `read` / `internal` with `surfacesUntrustedContent`, because a machine source's `ref` is copied from an external feed. They pass the MCP safety floor. None returns counts per tag: `GET /summary` is admin-only because a count describes the whole collection, and these tools can be granted to non-admin MCP users. Withdrawn source elements are dropped from the provenance they return, since they no longer support the tag.

The `token:<symbol>` tag (lower case, such as `token:usdt`) is what `blockchain-find-token` and `blockchain-contract-activity` read to mark the real contract behind a token symbol. See [system-chain-query-tools.md](../../../../docs/system/system-chain-query-tools.md#symbols-and-verified-tokens).

## Source Map

| Path | Contents |
|---|---|
| `AddressTagsModule.ts` | `IModule` implementation; publishes service, mounts routers, registers menu item + submenu tabs, registers ingestion jobs, registers the tag-change curation type |
| `services/address-tag.service.ts` | Singleton service — all business logic including `syncSource` and the liveness derivation |
| `services/tag-ingestion.service.ts` | Runs sources, owns cursors/run-state/settings in module KV |
| `services/AddressTagDefinitionStore.ts` | Stores what machine sources say their tags mean, behind `syncDefinitions` and `getTagDefinitions` |
| `ai-tools.ts` | The three read-only AI tools, `runTagTool`, and the `watch('ai-tools')` registration of all six tools |
| `buildJudgementAiTools.ts` | The three judgement ledger tools and `NO_OSCILLATION_RULE` |
| `services/requireManualExpiry.ts` | The expiry rules, shared by the service, the propose tool, and the curation type |
| `services/requireTagText.ts` | The one tag-text rule, `RESERVED_TAG_PREFIXES`, and `LABEL_TAG_PREFIXES`, shared by the service and the ledger |
| `services/AddressTagJudgementLedger.ts` | Judgement validation, append, and paged read with `supersededBy` |
| `services/AddressTagJudgementStore.ts` | Ledger storage: insert and read only |
| `services/IAddressTagChangeRecorder.ts` | The one ledger method the tag service depends on, `recordChange` |
| `services/describeRecordedChange.ts` | The sentence stored on each recorded tag change |
| `services/AddressTagChangeProposalStore.ts` | Proposed tag changes and their atomic decision claim |
| `services/AddressTagProposalStore.ts` | The storage both kinds of proposal share |
| `services/AddressTagLedgerProposalStore.ts` | Proposed ledger entries |
| `services/describeProposedJudgement.ts` | The queue fields both curation types show |
| `services/createTagChangeCurationType.ts` | The `address-tags:tag-change` curation type |
| `services/createLedgerEntryCurationType.ts` | The `address-tags:ledger-entry` curation type |
| `api/AddressTagsJudgementsController.ts` | Admin ledger read and append handlers |
| `sources/ITagSource.ts` | Source contract (`snapshot`/`delta`/`lookup`, verify capability) |
| `sources/ofac-sdn.source.ts` | OFAC SDN streaming XML scanner (both export shapes) |
| `sources/usdt-blacklist.source.ts` | Tether event poll + `isBlackListed` verify pass |
| `sources/StablecoinScannerSource.ts` | Exchange, bridge, and DEX names from ACHIVX's Stablecoin Scanner |
| `sources/chainalysis.source.ts` | Per-address sanctions screen |
| `migrations/001_add_provenance_fields.ts` | Backfills `manual`/`active`/`sources` onto pre-provenance documents |
| `api/address-tags-user.controller.ts` | Read handlers + `parseList` (comma-separated query arrays) |
| `api/address-tags-admin.controller.ts` | Mutation/search/summary handlers + envelope validation |
| `api/address-tags-sources.controller.ts` | Source status/run/screen/settings handlers |
| `api/address-tags.routes.ts` | Router factories (guards applied at mount, except the injected login gate on `/by-tag`) |
| `__tests__/` | Module lifecycle, CRUD semantics, provenance/reconcile semantics, source fixtures, severity list coverage, the judgement ledger, its tools, its controller, and both curation types |

Consumers resolve the service via `context.services.get<IAddressTagService>('address-tags')` (or `watch()` for lifetime-sensitive callers) — never by importing this module.

## Further Reading

- [modules.md](../../../../docs/system/modules/modules.md) — module lifecycle and DI rules
- [system-database.md](../../../../docs/system/system-database.md) — `IDatabaseService` tiers and the `module_{id}_*` naming convention
- [system-auth.md](../../../../docs/system/system-auth.md) — `requireLogin` / `requireAdmin` semantics
