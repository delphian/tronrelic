# Chain Parameters Service

`ChainParametersService` keeps TRON network parameters fresh for energy/TRX conversions and APY math. Polls TronGrid every 10 minutes, persists to MongoDB, caches in memory for 1 minute.

## Why This Matters

TRON's energy-to-TRX ratio drifts daily with total staked TRX and network energy limits. Cost calculators, APY math, and any feature pricing energy in TRX consume this ratio — hardcoding it produces wrong prices the moment the network shifts.

## How It Works

A scheduled fetcher polls TronGrid, derives `energyPerTrx`, and writes a snapshot to MongoDB. The service reads the latest snapshot, caches it in memory for 1 minute, and exposes conversion methods.

Both this fetcher and the USDT parameters fetcher send their requests through `TronGridClient`, the platform's shared TronGrid client, which they receive through their constructors. That gives them the configured `TRONGRID_API_KEY*` keys, the 200ms request queue shared with block sync, and its retries on a network error, 5xx, or 429. Do not give either fetcher its own HTTP client: before this, both called TronGrid with no API key, and a single anonymous 429 during startup stopped the backend.

### Cached Fields

<a id="energy-system"></a>

| Field | Source | Purpose | Refresh |
|---|---|---|---|
| `totalEnergyLimit` | `getTotalEnergyLimit` chain param | Network energy capacity (~180B) | 10 min |
| `totalEnergyCurrentLimit` | `getTotalEnergyCurrentLimit` | Current adjusted limit | 10 min |
| `totalFrozenForEnergy` | `TotalEnergyWeight` from network state, converted to SUN | Denominator for `energyPerTrx` (about 18.7 billion TRX in January 2027) | 10 min |
| `energyPerTrx` | Derived: `totalEnergyLimit / (totalFrozenForEnergy / 1_000_000)` | Conversion ratio (about 9.6 energy/TRX in January 2027) | 10 min |
| `energyFee` | `getEnergyFee` chain param | Burn cost when no staked energy (100 SUN/unit) | 10 min |
| `totalBandwidthLimit` | `TotalNetLimit` from network state | Network bandwidth capacity | 10 min |
| `totalFrozenForBandwidth` | `TotalNetWeight`, converted to SUN | Denominator for `bandwidthPerTrx` | 10 min |
| `bandwidthPerTrx` | Derived: `TotalNetLimit / TotalNetWeight` | Conversion ratio | 10 min |
| `blockRewardSun` | `getWitnessPayPerBlock` chain param | SUN paid to a block's producer, for the staking rewards calculator (8 TRX in November 2026). Optional: absent on older snapshots, never defaulted to 0 | 10 min |
| `voteRewardSun` | `getWitness127PayPerBlock` chain param | SUN shared across the top 127 Super Representatives per block (128 TRX in November 2026). Optional, as above | 10 min |

### Staking History

Every snapshot is kept, so the collection is also the record of how network-wide staking moved. `getStakingHistory(days)` returns one `IStakingHistoryPoint` per UTC day, oldest first: TRX staked for energy, TRX staked for bandwidth, and both ratios. Each point is the last snapshot of its day, so the newest point is the current reading.

`GET /api/chain-parameters/staking-history?days=180` serves it publicly as `{ success, history }`. Leave `days` out for everything recorded. `DailySnapshotHistory` (`src/backend/lib/`) keeps every day in memory and reads only from the newest held day when a snapshot arrives, so neither page views nor the collection's growth repeat the full aggregation. The energy markets page draws its staking graphs from it.

Snapshots stored before 2025-11-29 hold a fixed 32 billion TRX estimate for energy and no bandwidth total. The history leaves out any snapshot with no bandwidth total, and any new code reading old snapshots must do the same. Do not add an expiry index to `chainParameters`, because that would delete the history.

### Why 10 Minutes

Chain parameters drift over hours, not seconds. 10 minutes balances freshness against TronGrid quota and pairs with the 1-minute in-memory cache (9 cache hits per refresh). Fetch completes in 200–500ms.

### MongoDB Caching and Fallback

Snapshots persist to the `chainParameters` collection (indexed `{ network, fetchedAt: -1 }`) so parameters survive restarts and can be shared across instances. If the collection is empty (fresh install, dropped collection, DB error), the service returns a hardcoded fallback (`energyPerTrx: 5625`, `energyFee: 100`) and logs `WARN: No chain parameters found in database, using fallback`. Fallback prevents startup failure while the scheduler catches up.

The scheduled `chain-parameters:fetch` job pushes the snapshot it just wrote into the service's in-memory cache by calling `primeCache(parameters)`. Without that push the cache is only ever rewritten inside `getParameters()`, and the synchronous converters read the cache directly rather than awaiting a reload — so on a process where nothing calls `getParameters()`, they would keep converting against the snapshot warmed at startup while the database already held a current one.

The in-memory cache is a simple TTL guard inside the service:

```typescript
private cachedParams: IChainParameters | null = null;
private cacheExpiry: number = 0;
private readonly CACHE_TTL_MS = 60_000;

async getParameters(): Promise<IChainParameters> {
    if (this.cacheExpiry < Date.now()) {
        this.cachedParams = await ChainParametersModel
            .findOne({ network: 'mainnet' })
            .sort({ fetchedAt: -1 })
            .lean();
        this.cacheExpiry = Date.now() + this.CACHE_TTL_MS;
    }
    return this.cachedParams!;
}
```

## Conversion Math

Never hardcode any of these formulas — call the service. All inputs/outputs are plain numbers; SUN-vs-TRX is the caller's responsibility.

| Method | Formula | Returns |
|---|---|---|
| `getEnergyFromTRX(trx)` | `trx × energyPerTrx` | Energy units |
| `getBandwidthFromTRX(trx)` | `trx × bandwidthPerTrx` | Bandwidth units, or 0 when no usable ratio is cached |
| `getTRXFromEnergy(energy)` | `energy / energyPerTrx` | TRX |
| `getEnergyFee()` | (cached) | SUN per energy unit |
| `getAPY(energy, sun, days)` | see below | Percent (e.g. `15.5`) |

`getAPY` derivation:

1. `trx = energy / energyPerTrx` — TRX equivalent of the energy being rented.
2. `cost = (energy × sun) / 1_000_000` — total rental cost in TRX.
3. `dailyReturn = cost / days / trx` — daily return rate.
4. `APY = dailyReturn × 365 × 100`.

## USDT Parameters Service

`UsdtParametersService` is the parallel cache for USDT TRC20 transfer energy cost (`~65,000` units, dynamic). Always call `getStandardTransferEnergy()` or `getFirstTimeTransferEnergy()` — never hardcode `65000`. USDT cost is fetched on its own scheduler (see `usdt-parameters:fetch`) and combines with `ChainParametersService` for transfer-cost normalization.

The fetcher measures two costs on every run by simulating USDT transfers through TronGrid's `triggerconstantcontract`, which executes a call without broadcasting it. `standardTransferEnergy` is a transfer to a wallet that already holds USDT. `firstTimeTransferEnergy` is a transfer to a freshly generated address, which stands for any wallet whose USDT balance is currently zero, including one that emptied its balance. It costs more because the recipient's balance is written into an empty storage slot. Never derive one figure from the other: the gap is a fixed storage cost multiplied by USDT's dynamic energy penalty, so it is not a fixed ratio.

TronGrid reports a reverted simulation as `result.result: true` with a small `energy_used`, so the fetcher rejects any response that carries a `message`, a `FAILED` transaction result, or no event logs, and rejects a first-time figure that is not above the standard one. A rejected fetch logs an error with what TronGrid returned and saves nothing, so consumers keep the last stored values. Both simulations are sent from a sample wallet that must hold at least 1 USDT. If it runs dry, every fetch fails with a logged revert until the address in `usdt-parameters-fetcher.ts` is replaced. At startup, `src/backend/index.ts` waits for the first fetch, so a failure that outlasts the client's retries stops the backend from starting.

### Transfer Cost History

`GET /api/usdt-parameters/transfer-cost-history` answers `{ success, history }`, where `history` is an `IUsdtTransferCostHistory`: each change in the TRX a standard USDT transfer burns for energy since December 2022, and the newest day the last one is known to hold for. `UsdtTransferCostHistory` builds it by multiplying the recorded `standardTransferEnergy` by the recorded `energyFee` for each day and keeping the days where either changed. Both collections must therefore keep every snapshot, so never add an expiry index to `usdtParameters` or `chainParameters`.

The transfer's own work has been 14,650 energy throughout. The rest is the surcharge TRON's dynamic energy model adds for a busy contract. USDT stays at the surcharge's limit, so its cost moves when a governance vote takes effect:

| From | Transfer energy | SUN per energy | TRX burned | Proposal |
|---|---|---|---|---|
| 2022-12-04 | 14,650 | 420 | 6.15 | 79, energy price raised from 280 |
| 2023-02-05 | 31,895 | 420 | 13.40 | 83, surcharge introduced, at most 120% |
| 2024-09-19 | 64,285 | 210 | 13.50 | 95, surcharge limit raised to 340% and energy price halved |
| 2025-08-29 | 64,285 | 100 | 6.43 | 104, energy price cut |

These four are entered in the code because they came before TronRelic's first reading on 2025-10-13. They are finished history, not current values. Every later change is found in the readings, without a proposal number, and appears once the next recorded day has ended with the same values. Without that rule a wrong reading would show as a change: for about eight hours from 2025-10-21 19:50 UTC, the stored `standardTransferEnergy` is the first-time recipient figure, 130,285. Any new code reading old `usdtParameters` snapshots must allow for those readings too.

## Rules

- Never hardcode `energyPerTrx`, `bandwidthPerTrx`, `energyFee`, or `5625` / `100` / `65000` literals — call the service.
- Both `getEnergyFromTRX` and `getBandwidthFromTRX` are synchronous so a caller on the block path can use them, and both return 0 rather than throwing when no usable ratio is cached. A caller that must tell "no resource" apart from "ratio not known" has to test the result — the two are the same number.
- **A conversion belongs at the moment being described, not at the moment being computed.** Both ratios drift with network-wide staking, so converting a past transaction's staked amount later describes a different network than the one the transaction happened on. Where a caller stores the result, convert when the transaction is in hand and store the figure; do not recompute it on a later pass.
- Never bypass the in-memory cache; one method call per conversion is fine, the cache absorbs it.
- `IChainParametersService`, `IChainParameters`, `IChainParametersFetcher` live in `@/types` so frontend, backend, and plugins consume them without circular deps.

## Key Interfaces

```typescript
// packages/types/src/chain-parameters/
interface IChainParameters {
    network: 'mainnet' | 'testnet';
    parameters: {
        totalEnergyLimit: number;
        totalEnergyCurrentLimit: number;
        totalFrozenForEnergy: number;
        energyPerTrx: number;
        energyFee: number;
        totalBandwidthLimit: number;
        totalFrozenForBandwidth: number;
        bandwidthPerTrx: number;
        blockRewardSun?: number;
        voteRewardSun?: number;
    };
    fetchedAt: Date;
    createdAt: Date;
}

interface IChainParametersService {
    getParameters(): Promise<IChainParameters>;
    getStakingHistory(days?: number): Promise<IStakingHistoryPoint[]>;
    getEnergyFromTRX(trx: number): number;
    getBandwidthFromTRX(trx: number): number;
    getTRXFromEnergy(energy: number): number;
    getAPY?(energy: number, sun: number, days: number): number;
    getEnergyFee(): number;
}

interface IChainParametersFetcher {
    fetch(): Promise<IChainParameters>;
}
```

## Implementation Files

| File | Role |
|---|---|
| `src/backend/modules/chain-parameters/chain-parameters.service.ts` | Cached service + conversion methods + fallback |
| `src/backend/modules/chain-parameters/chain-parameters-fetcher.ts` | Polls TronGrid, derives ratio, writes snapshot |
| `src/backend/database/models/chain-parameters-model.ts` | Mongoose schema + indexes |
| `src/backend/modules/scheduler/jobs/core-jobs.ts` | Registers `chain-parameters:fetch` cron `*/10 * * * *` and primes the service cache with each fetched snapshot |
| `src/backend/api/routes/chain-parameters.router.ts` | Public staking history route |
| `src/backend/lib/DailySnapshotHistory.ts` | Keeps a snapshot collection's last reading of each day in memory, for history graphs |
| `src/backend/modules/usdt-parameters/UsdtTransferCostHistory.ts` | The USDT transfer cost history, served by `src/backend/api/routes/usdt-parameters.router.ts` |
| `packages/types/src/chain-parameters/` | `IChainParameters`, `IChainParametersService`, `IChainParametersFetcher`, `IStakingHistoryPoint` |

## Related

- [environment.md](../environment.md) — TronGrid API keys and rate limiting
