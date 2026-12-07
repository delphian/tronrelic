# Blockchain Sync Architecture

How TronRelic retrieves blocks from TRON, enriches transactions, dispatches them to observers, and persists everything to MongoDB.

## Why This Matters

The sync pipeline controls how blocks reach the database and how observers receive transactions. Misunderstanding the distributed lock, the split between the prepare and commit loops, the two heights that split produces, or the three observer types leads to misdiagnosed stalls, double-processed blocks across instances, dropped transactions, or feature additions that block sync.

## Pipeline Overview

Preparing a block and committing it are two independent loops.

A scheduled `blockchain:sync` job (15-second cron) acquires a Redis lock, fetches up to 60 blocks per invocation from TronGrid, and **prepares** each one: fetch, enrich, parse, calculate aggregates. Nothing is written. That loop never waits on a clock; it runs as fast as the 200ms TronGrid throttle allows and then idles until the next tick. Backfill of missed blocks runs alongside, scanning a 240-block window behind the written cursor.

The second loop is `BlockEmitter`, which holds a lead of prepared blocks and **commits** them on its own clock at TRON's 3-second cadence. Committing a block means writing its transactions, writing the block document, advancing the sync cursor, notifying observers, ingesting alerts, and broadcasting `block:new` — in that order. That lead is the buffer, and it is what covers a slow TronGrid response, a retry, or a late tick. Sources: `src/backend/modules/blockchain/blockchain.service.ts`, `src/backend/modules/blockchain/block-emitter.ts` for the clock, and `src/backend/modules/blockchain/block-committer.ts` for the commit.

**The buffer holds unwritten blocks, and that is the point.** A block does not exist at any height until its slot arrives, so the REST endpoints, a server-rendered page, a plugin's own collections, and the live feed all report the same height by construction rather than by discipline at each read site. An earlier arrangement buffered only the `block:new` broadcast, which left the API reporting a height the feed had not reached and observer-derived data written at a third height again.

Two costs come with that property, and both are deliberate. The whole deployment sits about a buffer's depth — twenty blocks, roughly 60 seconds — behind the chain head, uniformly rather than on one surface. And the buffer holds each block's full parsed transaction list, bounded by `emitBufferMaxDepth`.

### The Two Heights

Because the buffer sits between fetching and writing, the pipeline tracks two heights, and using the wrong one is the easiest mistake to make here.

| Height | Stored as | What it means | Used for |
|---|---|---|---|
| Fetch height | `meta.lastFetchedBlock` | How far fetching has got, including blocks still in the buffer | The forward walk's resume point, and `resolveCaughtUp` |
| Written cursor | `cursor.blockNumber` | How far committing has got — what actually exists | Backfill gap detection, and everything that reads data |

The forward walk resumes from the **fetch height**, because walking from the written cursor would re-enqueue every block still waiting for its slot on every tick. `resolveCaughtUp` measures from the fetch height too, because the question it answers is whether *ingestion* is keeping up, and ingestion is fetching; measuring from the written cursor would report a healthy syncer as permanently a buffer's depth behind and eat most of the headroom below the 45-to-65-block dead band that decides when to stop buffering. `resolveBlockPacing` is unaffected: it is evaluated at fetch time, on the block's own header timestamp, before the block enters the buffer.

Backfill still uses the written cursor, because what it looks for is a hole in stored history, and a block sitting in the buffer is not a hole — it is work in flight.

## Block Retrieval

### Distributed Lock

Sync acquires a Redis lock at `${REDIS_NAMESPACE}:locks:blockchain-sync` with a 14-second TTL before processing. This prevents concurrent syncs across multiple backend instances or scheduler restarts — without it, two workers would race to advance the same cursor and double-write transactions.

The TTL is sized just under the sync cron period so the lock always self-releases before the next tick, even when a run dies without reaching its release. **Change it whenever you change the schedule.** A TTL longer than the period silently skips ticks, and one much shorter lets two runs overlap.

### Per-Tick Batch

`blockchainConfig.batchSize = 60` caps how many blocks process in one scheduler invocation. At a 15-second tick the chain produces about five blocks, so the cap is headroom for catching up after a stall rather than a steady-state limit.

### Live Tip Reserve

The forward walk stops at the **live tip**, which is the chain head minus `liveTipReserveBlocks` (`BLOCKCHAIN_LIVE_TIP_RESERVE_BLOCKS`). That reserve is **0 by default**, so the live tip is normally the head itself.

It defaults to zero because holding the cursor back does not buffer any work, which is worth stating plainly since it is an intuitive thing to expect. Each tick enqueues every block from the cursor up to the target, so the batch is always exactly the chain's production over one tick, whatever the reserve is set to. Raising it only settles the cursor that many blocks lower. Queue depth still falls to zero at the tick boundary, and the held-back blocks have no queued job, so they cannot cover a late tick. The one guaranteed effect is latency.

The buffer that does hold already-fetched blocks is the emitter's, described under [Commit Buffering](#commit-buffering) below. Leave this reserve at zero unless a deployment wants deliberate distance from a tip its provider serves inconsistently, and keep it well below `liveChainThrottleBlocks`, because the lag it adds counts toward the block age that decides how a block is classified.

Two consequences apply when it is nonzero. The scheduler measures `blocksBehind` against the tip rather than the head, so the dead band below is not shrunk by the reserve. The `lag` figure in the status payload still counts from the raw head, so the deployment reports a lag equal to the reserve rather than zero — which is why the payload echoes `liveTipReserveBlocks` and the `/system` console offsets its amber step by it.

Backfill and parity targets always run up to the raw head, because a block already known to be missing is old work and holding it back would serve no purpose.

### Backfill Window

`maxBackfillPerRun = 240` blocks. Before advancing the main cursor, sync prioritizes the backfill queue — blocks that previously failed processing or arrived out of order — scanning back up to 240 blocks. Gap-free historical coverage is the goal; the cursor only advances once the backfill queue is empty for the window.

### TronGrid API Throttle and Key Rotation

The TronGrid HTTP client (`tron-grid.client.ts`) enforces a **200ms minimum gap between requests** (`REQUEST_THROTTLE_MS`) regardless of which sync stage triggered the call. With three keys configured (`TRONGRID_API_KEY`, `_2`, `_3`), requests round-robin through them; a single populated key uses that key alone. Per-key, this stays well under TronGrid's ~1,000 req/sec ceiling.

### Retry

TronGrid calls use exponential backoff through `src/backend/lib/retry.ts`. The head lookup uses the configurable `blockchainConfig.retry` (`retries: 3, delayMs: 750, factor: 2` by default). A block fetch (`getBlockByNumber()`) has two separate budgets. A transient 5xx or network error is retried up to six times, starting at 1 second and doubling. A successful reply with no block header timestamp, which is what a TronGrid node sends for a block it has not served yet, is retried up to three times at roughly 1, 2, and 4 seconds, then fails with `BlockNotYetAvailableError`. That case is common at the chain head, because the node reporting the head can be seconds ahead of the node serving blocks by number. A block that still fails lands in the backfill queue for a later tick. Each wait is randomized to between half and all of that value (jitter), so concurrent callers do not retry at the same instant, and no single wait exceeds 30 seconds. When a response carries a `Retry-After` header, the helper waits at least that long, and it gives up instead if the server asks for more than a minute. An HTTP 4xx other than 408, 425, or 429 is not retried, because repeating it gets the same refusal.

### TRX Price

Step 2 of preparing a block reads the TRX/USD price from `src/backend/services/price.service.ts`. That service calls CoinGecko through the providers module's `CoinGeckoClient`, so it uses the key and base URL saved on the CoinGecko card. It caches a price for 60 seconds, and blocks prepared together share one request. After a failed request it backs off, starting at 30 seconds and doubling up to 10 minutes, or longer if CoinGecko sent `Retry-After`. A disabled CoinGecko card is not a failed request: the service re-reads the card every 30 seconds, so switching it back on takes effect quickly. While it backs off, it serves the last known price if that price is under 15 minutes old. Otherwise the block is stamped with a null price. Without that backoff, a single rate-limit response turned into one request per block, and the flood kept CoinGecko's limit in force.

### An Unreachable Chain Head Does Not Abort the Tick

A tick opens by asking TronGrid for the chain head, and that one call used to decide everything after it: on failure the tick scheduled nothing, including the backfill queue, which is old work that never needed the head. `resolveChainHead()` now falls back to `meta.lastNetworkHeight` — the height recorded by the previous tick — so repair work continues while the head is unreachable.

This cannot replay a block. The height is only ever the ceiling of the forward walk, which starts at the stored cursor, so a stale ceiling shrinks the batch rather than rewinding it. Two rules in `chain-head.ts` keep that true. The height is used **exactly as recorded and never extrapolated forward**, because a height above the real head would schedule blocks TRON has not produced, each costing the client's not-yet-served retries (about seven seconds) before landing in cooldown as a phantom backfill entry. And the fallback is **refused when there is no usable cursor**, because `getLastProcessedBlock()` seeds a fresh install *from* the height rather than bounding a walk with it — a cold start needs a live head, and waiting one tick costs nothing.

A tick running on a cached height records `meta.lastError` rather than clearing it, and skips the lag warning, since lag measured against a frozen ceiling improves the longer the outage lasts.

## Commit Buffering

Prepared blocks go to `BlockEmitter`, which holds a lead of them and commits one at a time on its own clock. Sources: `src/backend/modules/blockchain/block-emitter.ts` for the loop, `block-committer.ts` for what a commit does, `block-emit-buffer.ts` for the arithmetic, `block-pacer.ts` for the carried deadline.

**The clock is split from the commit.** `BlockEmitter` decides *when* a block is released; `BlockCommitter` decides *what* a release does. The emitter therefore knows nothing about MongoDB, observers, alerts, or the WebSocket server, and a test can drive either half on its own. `BlockchainService` installs the committer through `BlockEmitter.setCommitSink()` in its constructor, which has to be a setter rather than a constructor argument: the service obtains the emitter in a field initializer, before the constructor body creates the alert service the committer needs.

**A commit writes first, then announces.** The order is transactions, block document, cursor, then observers, broadcast, alerts. Writing first is what makes the height real before anything is told about it, so a client that receives `block:new` and immediately queries for that height finds it. The cursor is written last of the three because it is the marker saying everything below it is complete.

**Commits are serialized.** `BlockCommitter.submit` returns immediately and appends to a single promise chain, so the release clock measures slots rather than how long a write takes, while commits still happen one at a time in order. Two in flight at once would race the cursor and interleave the shared batch accumulator. A slow write therefore shows as a rising `commitQueueDepth` on `/system` instead of as a feed that drifts.

**A failed commit is dropped, not retried.** The block was never written, so the cursor never advanced past it and the next tick's forward walk picks it up again. Retrying inside the commit chain would stall every block behind it for a fault the normal path already repairs.

**The wait is not inside the worker.** It used to be, sitting immediately before the broadcast. The BullMQ worker processes one job at a time, so waiting there blocked the next fetch: the pipeline held no fetched block in reserve, and a slow TronGrid response, a retry, or a late tick went straight to the screen as a gap. Nothing on the backend could cover it. Separating the two loops is what makes a reserve possible at all.

**Observers must not be notified with an await between the batch clear and the flush.** The observer service keeps one batch accumulator, cleared at the start of a block and flushed at the end, shared across every block. Since a catch-up run commits several held blocks in a row, an await placed inside that window would let one block's transactions land in another block's batch. `BlockCommitter.dispatchToObservers` is written without a single await for that reason, which costs nothing because every call it makes is either synchronous or fire-and-forget by contract.

**The lead is built once and rebuilt continuously.** At startup the emitter holds its first `targetDepth` blocks without releasing — that hold is what buys the lead, and without it every arrival finds the previous release already due, goes straight out, and the buffer retains nothing. After a drain it rebuilds by releasing at `refillIntervalMs` (3300ms), slightly slower than the chain produces, so the surplus accumulates back into depth. Releasing at exactly the arrival rate would hold whatever depth it had forever, which is why a buffer without a refill step covers one gap and then runs flat for good.

**Target is corrected toward from both sides.** Above target and below the catch-up depth, the buffer releases at 2700ms — as far below the block time as the refill interval sits above it — so a surplus is given back instead of being kept. Only the exact target releases at the chain's own rate. That band used to release at the block time as well, which made every depth from target to the catch-up depth an equilibrium: the ordinary arrival pattern is bursty, since a scheduler tick hands over a whole batch at once, so the buffer would routinely be pushed to the top of the band and stay there, holding several blocks of latency no operator had asked for and getting nothing in return. A surplus buys no more protection than the configured lead already provides.

**A stall is not a debt.** When a block arrives at an empty buffer, any part of the carried deadline that has fallen into the past is discarded. The slots that went by while the buffer sat empty were missed because nothing arrived, not because the clock ran late, and repaying them releases arrival after arrival with no wait — which keeps the buffer empty through the whole repayment instead of using those arrivals to rebuild the lead. A deadline still in the future is left alone, since that is the ordinary refill case and the wait the next arrival inherits is exactly what grows the lead back.

**The clock is a deadline that carries forward, not a per-release stopwatch.** A stopwatch that resets each time can only add delay: a release running 400ms late still gets a fresh full interval, so the average is never below the block time and is above it whenever anything runs slow. Against a chain producing at exactly three seconds that surplus accumulates until the syncer decides it is behind, dumps its backlog, and starts over — the sawtooth users saw as a feed alternating between stalling and spurting. Debt is capped at `maxPacingDebtBlocks = 3` (`BLOCKCHAIN_MAX_PACING_DEBT_BLOCKS`) so an outage cannot bank unlimited catch-up and release it as a burst.

### Buffer Settings

These five are **runtime configuration, not environment variables**. They are stored on the `system_config` document and edited on the Configuration tab of `/system/system`, where saving applies them to the running feed immediately — no restart, and no container recreate. The defaults below live in `src/backend/config/emit-buffer.ts`, which is also where the accepted range for each field is declared.

They are configured this way because the only reliable evidence that a lead is too small is the underrun count on the console, which is a reading you take from a running deployment. When acting on that reading required editing a `.env` file and recreating the container, the settings were in practice never tuned at all.

| Setting | Default | Meaning |
|---|---|---|
| `emitBufferTargetDepth` | 20 | Lead to hold. Covers three fully missed sync ticks plus a skipped chain slot. Zero switches buffering off, which is the behaviour-preserving setting for a staged rollout. |
| `emitBufferCatchupDepth` | 33 | Depth above which the buffer drains at the catch-up interval so a tick's burst does not settle in as permanent latency. |
| `emitBufferMaxDepth` | 66 | Depth above which blocks go out with no wait. At this point latency hurts more than jitter and something upstream is wrong. |
| `emitBufferRefillIntervalMs` | 3300 | Spacing below target. Regains one block of lead per ten released, and its distance above the block time also sets the drain spacing below it. |
| `emitBufferCatchupIntervalMs` | 2000 | Spacing above the catch-up depth, so a tick's burst drains rather than being held as latency. |

The spacing used just above target is not a sixth setting. It is derived by mirroring `emitBufferRefillIntervalMs` about the block time — 300ms above becomes 300ms below, so 2700ms at the defaults — which means one number expresses how hard the buffer corrects itself in either direction. It is floored at half a block time so a very long refill interval gives a surplus back briskly rather than all at once.

The update endpoint enforces three rules a per-field range cannot express, and rejects the save rather than correcting it: the depths must increase, the refill interval must be longer than one block time, and the catch-up interval must be shorter than one. All three mistakes are otherwise silent — the first leaves the buffer permanently short of its lead, the second lets it cover one gap and then run flat for the life of the process, and the third drains a burst no faster than the chain produces, so the backlog stays. `BlockEmitter` still clamps a non-increasing set of depths on top of that, because a config document can also be edited directly in MongoDB, and the emitter must never be the thing that fails on a bad number.

Applying a change mid-flight needs no special handling beyond cancelling the pending timer, since the release clock reads these values fresh on every decision. A lowered target leaves the buffer above its new catch-up depth, so the surplus drains at the faster interval; a raised target leaves it below, so it refills at the slower one over the following minute. Seeding is not repeated, because stalling the feed to rebuild a lead is exactly what an operator watching the console would read as a broken save.

The lead costs latency, but it buys something the arrangement it replaced did not. Paced ingestion stretched each one-minute batch across the whole minute, leaving the feed about twenty blocks behind the chain with nothing held in reserve. Twenty blocks of buffer on a 15-second tick puts it roughly nineteen to twenty-one blocks behind — about the same distance, except that the distance is now a reserve the feed can spend on an upstream gap rather than dead latency.

The lead is sized against the sync schedule rather than against the chain, because the schedule is what actually interrupts the feed: a missed 15-second tick costs five blocks, against one for a skipped chain slot. That is also the lever worth reaching for before growing the buffer further. A shorter `blockchain:sync` period — moved together with `BLOCK_SYNC_LOCK_TTL`, which is sized just under it — reduces what a missed tick costs, so the same protection needs a smaller lead and less latency. The TronGrid request budget is unchanged either way, since it is the same blocks in smaller batches.

A block that is not live work is broadcast immediately and never enters the buffer. The buffer is flushed first so the feed cannot run backwards, since a catch-up block is newer than everything held. Spending a live block's three-second slot on a block from the backfill queue is what puts the syncer further behind.

### Which Blocks Get Buffered

The decision is made per block, inside `processBlock`, from the block header's own timestamp — `resolveBlockAgeInBlocks` converts the age into a number of blocks behind the head, and the same dead band below classifies it.

It is deliberately *not* taken from the scheduler's `isCaughtUp` flag. That flag is decided once per tick and then rides along on every job in the batch, so a batch queued while behind stayed classified that way long after it had caught up. The flag is still passed, but only to seed the very first block after a restart, when there is no previous block's classification to fall back on inside the dead band. A header timestamp costs no extra request, never goes stale, and classifies backfill work correctly with no special case.

The two modes are separated by a dead band rather than a single boundary, because one threshold made the syncer flap: a lag hovering on it flipped mode nearly every tick, stuttering the feed and burying real transitions in log noise.

Sync stops buffering only once lag reaches `backfillEntryBlocks = 65` (`BLOCKCHAIN_BACKFILL_ENTRY_BLOCKS`), and starts again only once lag falls to `liveChainThrottleBlocks = 45` (`BLOCKCHAIN_LIVE_CHAIN_THROTTLE_BLOCKS`). Between 46 and 64 blocks behind it holds whichever mode it is already in, so lag oscillating inside the band changes nothing. Both figures are derived from `emitBufferTargetDepth`: the buffer's depth adds to every block's age, which puts steady-state age near 35 blocks at a 20-block target, and the resume threshold has to sit above that or sync never falls back far enough to resume pacing. Entry must stay strictly above the resume value — equal values collapse the band and restore the flapping.

The remembered mode is per-process. After a restart, or when the scheduler lock moves to another instance, a lag inside the band resolves to **behind**: broadcasting immediately costs only smoothness and drives lag straight down to where buffering resumes, whereas assuming "caught up" would buffer a genuinely lagging syncer and let it fall further behind.

### A Restart Loses Work, Not Data

The buffer holds blocks that have been fetched and parsed but not written, and it lives only in memory. A process that stops for any reason loses them.

That costs nothing but the refetch. Because the write is what advances the sync cursor, a block that never committed left no trace, and the next tick's forward walk fetches it again. This is the main practical benefit of buffering ahead of the write rather than behind it: a lost buffer is lost work rather than lost data.

One thing has to be corrected on the way back up. `meta.lastFetchedBlock` was advanced when each block entered the buffer, so it sits above blocks that never reached MongoDB, and a forward walk starting there would leave a permanent hole. `BlockchainService.resetFetchHeightToCursor()` runs once at startup and drops the fetch height back to the written cursor. On a deployment that has never recorded a fetch height the value reads as the cursor, so the first boot after this change needs no special case.

Shutdown deliberately **discards** the buffer rather than flushing it, which reverses what it used to do. When the buffer held blocks that were already written and only awaiting a broadcast, flushing was right — dropping them denied clients data the backend had. Now nobody is denied anything, and pushing a batch of writes into the moments before `process.exit` would only risk tearing one partway through.

### Reading It on `/system`

The Pipeline tab reports the two loops separately, because since ingestion stopped pacing itself they say different things. Both lags are measured from the block's own header timestamp, so reading them needs no call to TronGrid, and their tones come from `pipeline-health.ts` on the backend.

| Figure | Meaning |
|---|---|
| **Ingest lag** | Age of the newest *fetched* block. The figure that says whether ingestion keeps up. Amber once it exceeds the buffer's lead, which the buffer can then no longer hide; red at `backfillEntryBlocks`. |
| **Feed lag** | Age of the newest *committed* block. The delay a viewer actually experiences. Sits near `targetDepth` by design; amber at twice that. |
| **Buffer** | Current depth against target, the release rule in use, and the underrun count with the time of the latest. |
| **Commit queue** | Blocks given a slot and still being written. Above zero for more than a moment means writing is slower than the release clock. |

**Underruns are the number that matters.** A deployment holding a real lead never drains to zero, so any increase means the feed was exposed to an upstream gap and `targetDepth` is too small for what this deployment's provider actually does. Depth dipping below target on its own is normal; it refills.

Read the two underrun figures together, because either alone misleads. The first counts *episodes*: an episode opens when a release empties the buffer and closes only once depth is back at target, so a provider that stays slow for ten minutes reads as one incident rather than one per block. The second counts the *blocks released while exposed*, which is how long those episodes lasted. Three underruns covering four blocks is a provider that hiccups and a slightly larger `targetDepth` would absorb it; three covering nine hundred is a provider that cannot keep up, and no lead is large enough to fix that.

**The written cursor sits near the buffer target by design,** so the `lag` field of `/blockchain/status`, which measures it against the chain head, does not say whether ingestion is keeping up. Ingest lag and the commit queue do.

### The Frontend Does Not Buffer

`SocketBridge`, the component that owns the browser's single Socket.IO connection, dispatches each `block:new` event to Redux the moment it arrives. Do not add a playout buffer back to it.

It used to hold one. That buffer released blocks on its own clock — one every 3 seconds normally, every 2 seconds once three were waiting — but it had no equivalent of the refill rule above, so it could never rebuild a lead it had spent. Any burst pushed it deeper: a reconnect, a backend catch-up run, or a backgrounded tab whose timers the browser throttled left it sitting around eleven blocks behind the height the backend had committed, and it stayed there for as long as the tab was open. That put the block ticker out of step with every other surface, including a plugin page driven by a block observer, which is the disagreement `BlockEmitter` exists to prevent.

A deployment that wants a smoother feed raises `emitBufferTargetDepth` on the Configuration tab of `/system/system`, where the change reaches the running feed and every surface at once. The remaining unsmoothed case is last-mile network jitter, which the backend cannot control and a client buffer can only mask at the cost of that permanent offset.

## Per-Block Pipeline Stages

The eleven numbered stages are gone, and so is the single `processBlock`. Work is split by which loop it belongs to.

**Prepare** — in the BullMQ worker, flat out, nothing written:

| Step | Action |
|---|---|
| 1 | Fetch block from TronGrid (`getblockbynum`) |
| 2 | Get cached TRX/USD price |
| 3 | Fetch the block's transaction receipts (`gettransactioninfobyblocknum`) — **skipped unless an operator has switched it on**; see below |
| 4 | Parse transactions into records, decode event logs and token transfers ([system-blockchain-contract-events.md](./system-blockchain-contract-events.md)), and assemble the `IBlockData` observers will receive |
| 5 | Calculate block statistics and build the `block:new` payload |
| 6 | Hand the prepared block to `BlockEmitter`, then advance `meta.lastFetchedBlock` |

**Commit** — in `BlockCommitter`, one at a time on the release clock:

| Step | Action |
|---|---|
| 1 | Bulk-write transactions to Mongo (`bulkWrite` unordered) |
| 2 | Upsert the block document |
| 3 | Advance the sync cursor (`$max`) and clear the backfill entry (`$pull`) |
| 4 | Notify per-transaction, batch, block, and event observers |
| 5 | Broadcast `block:new` |
| 6 | Ingest alerts |
| 7 | Write the timing breakdown back to sync state |

`meta.lastTimings` reports `prepare`, `commit`, and a `total` that is their sum. **That total is work time, not wall-clock time.** The gap between preparing a block and committing it is the buffer's lead, which is a deliberate wait rather than effort spent, and including it would make every healthy block read as roughly one block period.

## Observer Dispatch

Observers receive a block when it is committed, **after** it has been written, not while it is being fetched. The dispatch is fire-and-forget per observer, so a slow observer cannot delay the next slot.

Observers used to be notified during ingestion, before the bulk-write, and this document used to claim that ordering let them transform or reject data before persistence. **It never did.** `notifyTransaction` awaits only `observer.enqueue()`, which pushes onto the observer's own queue and returns, and the array of Mongo write operations was fully built before the call. No observer could influence what was written, which is why moving dispatch after the write cost nothing real — and it gained something: an observer, and anything it writes, now sees a block that already exists at that height.

Within one commit the order after the write is observers, then the `block:new` broadcast, then alert ingestion. Observers go first because a client that receives `block:new` and immediately queries an API for a plugin's derived data races that plugin's observer. It costs nothing measurable, because notifying an observer only pushes onto an in-memory queue.

### Four Observer Types

| Base class | Receives | Queue cap | Overflow behavior |
|---|---|---|---|
| `BaseObserver` | Single enriched transaction | 1000 | Logs error and **clears the entire queue** |
| `BaseBatchObserver` | Accumulated batch (one call per block) | 100 batches | Drops the **incoming** batch, logs |
| `BaseBlockObserver` | Whole `IBlockData` (one call per block) | 50 blocks | Drops the **incoming** block, logs |
| `BaseEventObserver` | Matching contract events (one call per block, or an empty gap batch when receipts are missing); see [system-blockchain-contract-events.md](./system-blockchain-contract-events.md) | 100 batches | Drops the **incoming** batch, logs |

Each observer runs its own async queue. The blockchain service does not await the queue drain; it awaits only `enqueue()`, which is fast.

### Order Within a Block

The chain executes a block's transactions in the order the block lists them, so that order decides things an observer may need to know, such as whether a reclaim ran before or after the call its delegation was meant to serve. Two things hide it. Every transaction in a block shares one timestamp, and a batch observer receives its block grouped by transaction type, so a delegation and a reclaim arrive in separate arrays.

`payload.transactionIndex` restores it. It is the transaction's zero-based position in TronGrid's block array, counted before sync skips a transaction without contract data, so it matches the chain. Relate transactions from one block by `blockNumber` and then `transactionIndex`, never by `txId`, which orders them arbitrarily. The field is set only on transactions delivered by sync. It is not written to the `transactions` collection, so a document read back from MongoDB does not carry it.

### Error Isolation

If `observer.enqueue()` throws, the error is logged with the observer name and tx context, and the loop continues. Other observers still receive the transaction. Sync continues to the next transaction. A crashing observer cannot block sync or starve siblings.

### Persistence Is Unconditional

Every transaction in every block is written to the `transactions` collection regardless of which observers subscribed. Observer subscriptions filter *notifications*, not storage.

## Fresh Install

On first boot with no sync state, the cursor initializes to the **current network height**, not block 0. Indexing starts forward from the live chain tip. There is no automatic historical backfill — at TRON's ~5 blocks/sec produced over years, that would mean weeks of catch-up. Historical data, if needed, requires a separate one-time process or manual cursor seed.

## Energy and Bandwidth Are Off by Default

Per-transaction `energy`, `bandwidth`, and `internalTransactions`, and the block totals that sum them (`totalEnergyUsed`, `totalEnergyCost`, `totalBandwidthUsed`), are all populated only when an operator switches receipt fetching on. With it off — the default — `buildTransactionRecord` receives `info=null`, those fields are absent on every transaction, and the block totals are therefore always exactly zero.

The reason it is a switch rather than always-on is cost. The original comment weighed the wrong call, though, and the correction matters:

> Fetching transaction info would require one extra TronGrid call per transaction. A 200-tx block becomes 200 extra requests — at the 200ms client throttle, that's 40 seconds of additional latency per block, easily exceeding the 3-second target.

That is true of `/wallet/gettransactioninfobyid`, which answers for one transaction. `/wallet/gettransactioninfobyblocknum` answers for the whole block in a single call, so the real cost is **one** extra request and one extra 200ms throttle slot per block, whatever the transaction count. It is still off by default because it changes a live deployment's upstream traffic and the shape of the documents it writes, not because the volume is prohibitive.

### Turning It On

The switch is `fetchBlockReceipts` in the `provider:trongrid` config blob, edited from the **Block receipts** control on the TronGrid card at `/system/system?tab=config`. `processBlock` reads it per block, so a change takes effect on the next block with no restart. If the config store cannot be reached the answer is `false`, which is the behaviour every deployment had before the switch existed.

Nothing is backfilled. Blocks indexed while the switch was off keep their zeros, and only blocks synced after it is turned on carry real figures. A receipt list shorter than the block's transaction count is first retried, because it is what a TronGrid node sends, as a successful reply, for a block it does not hold yet: the client asks again up to three times at roughly 1, 2, and 4 seconds. A list still short after that is logged as a warning and the block is committed with `receiptsFetched: false`, because a partial upstream answer is not a reason to fail an otherwise complete block. Its MongoDB documents keep that state. Its ClickHouse copy is fetched again by the chain data repair job, which [system-chain-data-clickhouse.md](./system-chain-data-clickhouse.md#repair) describes along with the gap record that selects the block.

### Consumers Must Check `receiptsFetched`

Because the switch can be toggled and nothing is backfilled, a stored `totalEnergyCost` of `0` is ambiguous on its own: it means either a block that genuinely burned nothing, or a block indexed while receipts were off. Every block therefore carries a `receiptsFetched` boolean saying which.

**Reading any receipt-derived figure without checking that flag is a bug**, because structural zeros will be read as measurements. The four figures it qualifies are `stats.totalEnergyUsed`, `stats.totalEnergyCost`, `stats.totalBandwidthUsed`, and `stats.internalTransactions`, along with each transaction's own `energy`, `bandwidth`, `internalTransactions`, `events`, and `internalTransfers`, and whether its `tokenTransfers` came from logs or call data.

It is true only when the data is complete. A block holding no transactions is `true`, since there was nothing to retrieve and zero is the correct answer. A failed or partial fetch is `false`, because an undercount is not a measurement. A missing value means the block was indexed before the field existed and should be read as `false`.

| Surface | Where the flag appears |
|---|---|
| `blocks` collection | `receiptsFetched` on the block document, and so on `GET /api/blockchain/latest` |
| `block:new` WebSocket event | `receiptsFetched` beside `stats` in the payload |
| Block observers | `receiptsFetched` on `IBlockData` |

One field is absent rather than empty for a separate reason. A transaction's `internalTransactions` is omitted when it triggered none, instead of being stored as `[]`, because writing an empty array on every transaction cost about 12 KB per block to record that there was nothing to record. Count a missing value as zero rather than dereferencing it, and use `receiptsFetched` to tell "triggered none" from "never looked".

Chain parameters (`energyPerTrx`, `energyFee`) are fetched separately by `chain-parameters:fetch` (every 10 min) and exposed to the frontend via runtime config. They describe the network, not what a specific transaction consumed, so they are not an alternative to receipts either way.

Full field reference and the guards on the switch: [Providers Module README](../../src/backend/modules/providers/README.md).

## Monitoring

Sync metrics — current block, network block, lag, processing rate, per-stage timings, error counts — surface through `/system` and the admin API. See [system-api-blockchain.md](./system-api-blockchain.md) for endpoints and [system-api-scheduler.md](./system-api-scheduler.md) for the `blockchain:sync` job controls.

## Further Reading

- [plugins-blockchain-observers.md](../plugins/plugins-blockchain-observers.md) — building observers (`BaseObserver`, `BaseBatchObserver`, `BaseBlockObserver`, `BaseEventObserver`)
- [system-blockchain-contract-events.md](./system-blockchain-contract-events.md) — decoded event logs, token transfers, the log versus call-data source rule, and event subscriptions
- [system-scheduler-operations.md](./system-scheduler-operations.md) — how `blockchain:sync` is scheduled and toggled
- [tron-chain-parameters.md](../tron/tron-chain-parameters.md) — chain parameter fetch and caching
- [environment.md](../environment.md) — `ENABLE_SCHEDULER`, `TRONGRID_API_KEY*`, `BLOCK_SYNC_*` env vars
