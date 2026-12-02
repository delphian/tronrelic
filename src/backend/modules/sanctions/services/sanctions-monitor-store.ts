/**
 * @fileoverview Short-lived markers the sanctions request monitor uses to log
 * a list match once per source per quiet window, and to count warnings in the
 * current hour.
 *
 * - Redis keys sit under `sanctions:monitor:`, after the client's namespace
 *   prefix. Every key carries its own expiry, so nothing accumulates.
 * - Redis is shared across backend restarts, so a restart does not log every
 *   active source again.
 * - When a Redis call fails, the store falls back to process memory, so a
 *   Redis outage neither breaks requests nor removes the de-duplication.
 */

import type { ISystemLogService } from '@/types';

/** Prefix for every key this store writes. */
const KEY_PREFIX = 'sanctions:monitor:';

/**
 * Most markers held in memory during a Redis outage. Expired entries are
 * swept before this is reached; past it, the oldest entry is dropped, which
 * can only cause one extra warning, never a lost one. Counters are held
 * separately, so only markers are ever dropped.
 */
const MAX_MEMORY_ENTRIES = 10_000;

/** How long one Redis failure warning covers, so an outage logs once an hour. */
const REDIS_FAILURE_REPORT_SECONDS = 3600;

/**
 * The part of the Redis client the store uses. Structural so tests can pass a
 * fake and the module never imports the ioredis type; the platform's ioredis
 * client satisfies it.
 */
export interface ISanctionsMonitorRedis {
    set(key: string, value: string, expiryMode: 'EX', seconds: number, setMode: 'NX'): Promise<'OK' | null>;
    incr(key: string): Promise<number>;
    expire(key: string, seconds: number, mode: 'NX'): Promise<unknown>;
}

/** What the request monitor needs from storage. */
export interface ISanctionsMonitorStore {
    /**
     * Mark a key as seen for a while.
     *
     * @param key - What was seen, such as a source and the code it matched.
     * @param ttlSeconds - How long the mark lasts.
     * @returns True only for the call that created the mark, so exactly one caller logs.
     */
    claim(key: string, ttlSeconds: number): Promise<boolean>;

    /**
     * Add one to a counter that expires on its own.
     *
     * @param key - The counter, such as the current hour.
     * @param ttlSeconds - Lifetime set when the counter is created.
     * @returns The count after this call.
     */
    increment(key: string, ttlSeconds: number): Promise<number>;
}

/** One marker or counter held in memory while Redis is unavailable. */
interface IMemoryEntry {
    value: number;
    expiresAt: number;
}

/**
 * Redis-backed store with an in-memory fallback.
 */
export class SanctionsMonitorStore implements ISanctionsMonitorStore {
    private readonly memory = new Map<string, IMemoryEntry>();

    /** Counters, kept out of `memory` so eviction can never reset the hourly ceiling. */
    private readonly counters = new Map<string, IMemoryEntry>();

    /**
     * @param redis - Shared Redis client, or null to keep everything in memory, as tests do.
     * @param logger - Module logger; a Redis failure is reported at most once an hour.
     * @param now - Clock in milliseconds, injected so tests can move time.
     */
    constructor(
        private readonly redis: ISanctionsMonitorRedis | null,
        private readonly logger: ISystemLogService,
        private readonly now: () => number = Date.now
    ) {}

    /** @inheritdoc */
    async claim(key: string, ttlSeconds: number): Promise<boolean> {
        let claimed: boolean | null = null;
        if (this.redis) {
            try {
                claimed = (await this.redis.set(KEY_PREFIX + key, '1', 'EX', ttlSeconds, 'NX')) === 'OK';
            } catch (error) {
                this.reportRedisFailure(error);
            }
        }
        return claimed ?? this.claimInMemory(key, ttlSeconds);
    }

    /** @inheritdoc */
    async increment(key: string, ttlSeconds: number): Promise<number> {
        let count: number | null = null;
        if (this.redis) {
            try {
                const redisKey = KEY_PREFIX + key;
                count = await this.redis.incr(redisKey);
                // NX sets the expiry only when the key has none, so a crash
                // between INCR and EXPIRE cannot leave a counter that never
                // resets, and an existing expiry is never pushed back.
                await this.redis.expire(redisKey, ttlSeconds, 'NX');
            } catch (error) {
                this.reportRedisFailure(error);
                count = null;
            }
        }
        return count ?? this.incrementInMemory(key, ttlSeconds);
    }

    /**
     * Memory version of `claim`, used when Redis is absent or failing.
     *
     * @param key - What was seen.
     * @param ttlSeconds - How long the mark lasts.
     * @returns True when this call created the mark.
     */
    private claimInMemory(key: string, ttlSeconds: number): boolean {
        const live = this.liveEntry(key);
        if (!live) {
            this.store(key, { value: 1, expiresAt: this.now() + ttlSeconds * 1000 });
        }
        return !live;
    }

    /**
     * Memory version of `increment`, used when Redis is absent or failing.
     *
     * Counters are held outside the bounded marker map. The hourly warning
     * ceiling is measured against a counter, so evicting a live one restarts
     * it at one and lets another hour's worth of warnings through, whereas
     * dropping a marker costs only one extra warning. This map holds one key
     * per clock hour and drops expired keys on every call, so it stays small
     * without a size limit of its own.
     *
     * @param key - The counter.
     * @param ttlSeconds - Lifetime set when the counter is created.
     * @returns The count after this call.
     */
    private incrementInMemory(key: string, ttlSeconds: number): number {
        const now = this.now();
        for (const [candidate, value] of this.counters) {
            if (value.expiresAt <= now) {
                this.counters.delete(candidate);
            }
        }
        const live = this.counters.get(key);
        const entry = live
            ? { value: live.value + 1, expiresAt: live.expiresAt }
            : { value: 1, expiresAt: now + ttlSeconds * 1000 };
        this.counters.set(key, entry);
        return entry.value;
    }

    /** Return an entry that has not expired yet, or null. */
    private liveEntry(key: string): IMemoryEntry | null {
        const entry = this.memory.get(key);
        return entry && entry.expiresAt > this.now() ? entry : null;
    }

    /**
     * Save an entry, sweeping expired ones first when the map is full, then
     * dropping the oldest if it is still full.
     *
     * @param key - The marker.
     * @param entry - Its value and expiry.
     */
    private store(key: string, entry: IMemoryEntry): void {
        if (!this.memory.has(key) && this.memory.size >= MAX_MEMORY_ENTRIES) {
            const now = this.now();
            for (const [candidate, value] of this.memory) {
                if (value.expiresAt <= now) {
                    this.memory.delete(candidate);
                }
            }
            if (this.memory.size >= MAX_MEMORY_ENTRIES) {
                const oldest = this.memory.keys().next().value;
                if (oldest !== undefined) {
                    this.memory.delete(oldest);
                }
            }
        }
        this.memory.set(key, entry);
    }

    /**
     * Log a Redis failure, once an hour at most, so an outage shows up in the
     * module's logs without one line per request.
     *
     * @param error - What the Redis client threw.
     */
    private reportRedisFailure(error: unknown): void {
        if (this.claimInMemory('redis-failure', REDIS_FAILURE_REPORT_SECONDS)) {
            this.logger.warn({ error }, 'Sanctions request monitor: Redis unavailable, de-duplicating in memory');
        }
    }
}
