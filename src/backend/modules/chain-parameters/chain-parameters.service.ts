import type { IChainParametersService, IChainParameters, IDatabaseService, IStakingHistoryPoint } from '@/types';
import { ChainParametersModel, type IChainParametersDocument } from '../../database/models/chain-parameters-model.js';
import { DailySnapshotHistory } from '../../lib/DailySnapshotHistory.js';
import { logger } from '../../lib/logger.js';

/** SUN in one TRX. Staked amounts are stored in SUN and served in TRX. */
const SUN_PER_TRX = 1_000_000;

/** Milliseconds in one day, for stepping back whole days. */
const DAY_MS = 86_400_000;

/** What the staking history reads from each day's last snapshot. The staked amounts are in SUN. */
const STAKING_HISTORY_FIELDS = {
    totalFrozenForEnergy: 'parameters.totalFrozenForEnergy',
    totalFrozenForBandwidth: 'parameters.totalFrozenForBandwidth',
    energyPerTrx: 'parameters.energyPerTrx',
    bandwidthPerTrx: 'parameters.bandwidthPerTrx'
} as const;

/**
 * Name the UTC day a number of days before now, which is where a history of
 * that length starts.
 *
 * The step back goes no further than 1970-01-01, which is before any stored
 * snapshot. The public route passes on any positive number, and a large enough
 * one is outside the range a JavaScript date can hold, which makes
 * `toISOString()` throw.
 *
 * @param days - Whole days to step back.
 * @returns The day as `YYYY-MM-DD`, which sorts in date order as text.
 */
function utcDayBefore(days: number): string {
    return new Date(Math.max(Date.now() - days * DAY_MS, 0)).toISOString().slice(0, 10);
}

/**
 * Chain Parameters Service
 *
 * Provides cached TRON network parameters for energy/TRX conversions.
 * Implements IChainParametersService interface for use by market fetchers.
 *
 * Why this exists:
 * Market fetchers need to convert between TRX and energy amounts based on current
 * network conditions. This service maintains fresh chain parameters from the database
 * and provides conversion methods that reflect real-time staking ratios.
 *
 * Database access pattern:
 * Uses IDatabaseService for all MongoDB operations, enabling testability
 * through mock implementations. The ChainParametersModel is registered for
 * Mongoose schema validation and query building.
 *
 * Singleton pattern ensures all consumers share the same cache instance.
 */
export class ChainParametersService implements IChainParametersService {
    private static instance: ChainParametersService | null = null;
    private static database: IDatabaseService | null = null;

    private readonly COLLECTION_NAME = 'chainParameters';
    private cachedParams: IChainParameters | null = null;
    private cacheExpiry: number = 0;
    private readonly CACHE_TTL_MS = 60_000; // 1 minute

    /** Every recorded day of network-wide staking. Null until first asked for. */
    private stakingHistory: DailySnapshotHistory<keyof typeof STAKING_HISTORY_FIELDS> | null = null;

    /** Private to enforce the singleton; call setDependencies() then getInstance() to access the service. */
    private constructor() {}

    /**
     * Set dependencies for the service singleton.
     *
     * Must be called before getInstance() to inject the database service.
     * Typically called during application bootstrap in index.ts.
     *
     * @param database - Database service for MongoDB operations
     */
    public static setDependencies(database: IDatabaseService): void {
        ChainParametersService.database = database;

        // Create instance if needed and register model
        if (!ChainParametersService.instance) {
            ChainParametersService.instance = new ChainParametersService();
        }

        // Register Mongoose model for schema validation and query building
        database.registerModel('chainParameters', ChainParametersModel);
    }

    /**
     * Get the singleton instance of ChainParametersService.
     *
     * Creates the instance on first call and reuses it for all subsequent calls.
     * This ensures all consumers share the same cache, preventing duplicate
     * database queries and improving performance.
     *
     * @returns Singleton instance of ChainParametersService
     * @throws Error if setDependencies() has not been called
     */
    public static getInstance(): ChainParametersService {
        if (!ChainParametersService.instance) {
            ChainParametersService.instance = new ChainParametersService();
        }
        return ChainParametersService.instance;
    }

    /**
     * Initialize the service by warming the cache from database.
     *
     * Call this at startup to ensure synchronous methods like getEnergyFromTRX()
     * have data available immediately. Without this, those methods return 0 until
     * something calls getParameters() (e.g., /api/config endpoint).
     *
     * @returns true if cache was warmed successfully, false if no data in DB yet
     */
    async init(): Promise<boolean> {
        try {
            await this.getParameters();
            logger.info({ energyPerTrx: this.cachedParams?.parameters.energyPerTrx }, 'Chain parameters cache initialized');
            return true;
        } catch {
            logger.warn('Chain parameters not yet available in database');
            return false;
        }
    }

    /**
     * Get latest chain parameters from cache or database.
     *
     * Cache refreshes every minute to balance performance vs freshness.
     * Database is updated every 10 minutes by ChainParametersFetcher.
     *
     * @returns Latest chain parameters from mainnet
     * @throws Error if database service not initialized or no parameters found
     */
    async getParameters(): Promise<IChainParameters> {
        if (this.cacheExpiry < Date.now()) {
            if (!ChainParametersService.database) {
                throw new Error('ChainParametersService.setDependencies() must be called before using the service');
            }

            try {
                // Use registered model for sort support (IDatabaseService.findOne doesn't support sort)
                const model = ChainParametersService.database.getModel<IChainParametersDocument>(this.COLLECTION_NAME);
                this.cachedParams = await model.findOne({ network: 'mainnet' })
                    .sort({ fetchedAt: -1 })
                    .lean();
            } catch (error) {
                logger.error({ error }, 'Failed to fetch chain parameters from database');
                throw error;
            }

            if (!this.cachedParams) {
                const error = new Error('No chain parameters found in database. Chain parameters MUST be fetched from TronGrid before performing calculations.');
                logger.error(error.message);
                throw error;
            }

            // Only set cache expiry after successful fetch with valid data
            this.cacheExpiry = Date.now() + this.CACHE_TTL_MS;
        }

        return this.cachedParams!;
    }

    /**
     * Replace the in-memory snapshot with parameters just fetched from TronGrid.
     *
     * Without this, the synchronous converters below can serve a startup
     * snapshot indefinitely. They read `cachedParams` directly and cannot
     * await a refresh, and `cachedParams` is only ever rewritten inside
     * `getParameters()`. The scheduled `chain-parameters:fetch` job writes a
     * new database document every ten minutes but never calls
     * `getParameters()`, and on a quiet process nothing else calls it either —
     * so a caller on the block path could convert against a ratio from days
     * earlier while the database already held a current one. The fetch job
     * calls this method with the snapshot it just wrote, which closes that gap
     * for every synchronous converter at once.
     *
     * The cache expiry is pushed out by the normal time-to-live because the
     * value being stored is the freshest one that exists; re-reading the
     * collection a moment later would return the same document.
     *
     * @param parameters - The snapshot the fetcher just persisted. Pass the
     *   value `ChainParametersFetcher.fetch()` returned rather than re-reading
     *   the collection, so the cache and the stored document cannot disagree.
     */
    public primeCache(parameters: IChainParameters): void {
        this.cachedParams = parameters;
        this.cacheExpiry = Date.now() + this.CACHE_TTL_MS;
        // The new snapshot is now the current day's reading, so a cached
        // history would end on an older one.
        this.stakingHistory?.invalidate();
    }

    /**
     * Read the network's staking totals for the last days, one point per UTC
     * day.
     *
     * Any visitor's page view can ask for this, so every length is cut from
     * one history kept in memory, which reads only new days from the database
     * (see `DailySnapshotHistory`).
     *
     * @param days - How many days back to reach, at least 1. Omit for
     *   everything recorded.
     * @returns Points from oldest to newest, the last being the current reading.
     * @throws Error if the database service is not initialized or the read fails
     */
    async getStakingHistory(days?: number): Promise<IStakingHistoryPoint[]> {
        const history = await this.stakingHistoryReader().read();
        const firstDay = days === undefined ? '' : utcDayBefore(Math.max(Math.trunc(days), 1));
        return history
            .filter(entry => entry.day >= firstDay)
            .map(entry => ({
                day: entry.day,
                stakedForEnergyTrx: Math.round(entry.totalFrozenForEnergy / SUN_PER_TRX),
                stakedForBandwidthTrx: Math.round(entry.totalFrozenForBandwidth / SUN_PER_TRX),
                energyPerTrx: entry.energyPerTrx,
                bandwidthPerTrx: entry.bandwidthPerTrx
            }));
    }

    /**
     * Get the daily staking history reader, creating it on first use because
     * the database is injected after the singleton can already exist.
     *
     * Snapshots with no bandwidth total are left out. They come from early
     * builds that stored a fixed 32 billion TRX estimate for energy instead of
     * the network's real figure, and a graph that reached them would show a
     * drop that never happened.
     *
     * @returns The reader, which holds the days already read.
     * @throws Error if the database service is not initialized
     */
    private stakingHistoryReader(): DailySnapshotHistory<keyof typeof STAKING_HISTORY_FIELDS> {
        if (!ChainParametersService.database) {
            throw new Error('ChainParametersService.setDependencies() must be called before using the service');
        }

        this.stakingHistory ??= new DailySnapshotHistory(ChainParametersService.database, {
            collection: this.COLLECTION_NAME,
            match: {
                network: 'mainnet',
                'parameters.totalFrozenForEnergy': { $gt: 0 },
                'parameters.totalFrozenForBandwidth': { $gt: 0 }
            },
            fields: STAKING_HISTORY_FIELDS
        });
        return this.stakingHistory;
    }

    /**
     * Convert TRX to energy using current network parameters
     * Uses energyPerTrx ratio calculated from network state
     *
     * @param trx - Amount in TRX
     * @returns Energy amount (floored to integer)
     */
    getEnergyFromTRX(trx: number): number {
        if (!this.cachedParams) {
            logger.warn('Chain parameters not loaded, returning 0');
            return 0;
        }
        return Math.floor(trx * this.cachedParams.parameters.energyPerTrx);
    }

    /**
     * Convert TRX to bandwidth using current network parameters
     * Uses bandwidthPerTrx, which the fetcher derives from TotalNetLimit and
     * TotalNetWeight
     *
     * It carries one guard getEnergyFromTRX does not need. The bandwidth
     * fields joined the snapshot after the energy ones, so a document written
     * by an earlier build can still be the newest one in the collection and
     * carry no ratio. An unguarded multiplication would return NaN, and a
     * caller that stores the result persists a number failing every comparison
     * it is later used in. An unusable ratio reads as 0 instead, which is the
     * answer the not-loaded path already gives.
     *
     * @param trx - Amount in TRX
     * @returns Bandwidth amount (floored to integer), or 0 when no usable
     *   ratio is cached
     */
    getBandwidthFromTRX(trx: number): number {
        if (!this.cachedParams) {
            logger.warn('Chain parameters not loaded, returning 0');
            return 0;
        }
        const bandwidthPerTrx = this.cachedParams.parameters.bandwidthPerTrx;
        if (!Number.isFinite(bandwidthPerTrx) || bandwidthPerTrx <= 0) {
            logger.warn('Chain parameters carry no usable bandwidth ratio, returning 0');
            return 0;
        }
        return Math.floor(trx * bandwidthPerTrx);
    }

    /**
     * Convert energy to TRX using current network parameters
     * Uses energyPerTrx ratio calculated from network state
     *
     * @param energy - Energy amount
     * @returns Amount in TRX
     */
    getTRXFromEnergy(energy: number): number {
        if (!this.cachedParams) {
            logger.warn('Chain parameters not loaded, returning 0');
            return 0;
        }
        return energy / this.cachedParams.parameters.energyPerTrx;
    }

    /**
     * Calculate APY for energy rental
     * Compares rental cost to staking value over time
     *
     * Energy regenerates once per 24 hours, so minimum duration is 1 day.
     * Sub-daily rentals are clamped to 1 day for APY calculation.
     *
     * @param energy - Energy amount rented
     * @param sun - Rental price in SUN per energy unit
     * @param days - Rental duration in days
     * @returns APY as percentage (e.g., 15.5 for 15.5%)
     */
    getAPY(energy: number, sun: number, days: number): number {
        if (!this.cachedParams || days <= 0) {
            return 0;
        }

        const trx = this.getTRXFromEnergy(energy);
        const cost = (energy * sun) / 1_000_000; // SUN to TRX

        // Clamp duration to minimum 1 day (energy regeneration constraint)
        const effectiveDays = Math.max(1, days);

        return (cost / trx) * (365 / effectiveDays) * 100; // APY as percentage
    }

    /**
     * Get current energy fee (SUN per energy unit)
     * This is the cost to burn energy on TRON network
     *
     * @returns Energy fee in SUN (typically 100)
     */
    getEnergyFee(): number {
        return this.cachedParams?.parameters.energyFee ?? 100;
    }
}
