/**
 * @fileoverview A small in-memory cache whose entries expire and whose size is capped.
 *
 * The fees paid check and the counterparty check both read a public address
 * for any visitor, and both reuse what they read for a few minutes, so a page
 * reload or a shared link opened by several people costs no second read from
 * TronGrid or ClickHouse. They need the same three rules, which are kept here
 * so they are written once:
 *
 * - An entry is reused until its time is up, and is treated as missing after that.
 * - The cache holds a fixed number of entries, so memory stays bounded however
 *   many addresses visitors type.
 * - When the cache is full, the entry stored longest ago is dropped first.
 *
 * The cache knows nothing about what it stores. The caller decides what is
 * worth storing and must never store a failed read, because the next caller
 * would be served that failure until the entry expired.
 */

/** How one cache is timed and sized. */
export interface IExpiringCacheOptions {
    /** How long an entry is reused after it is stored, in milliseconds, unless `set` is given a shorter time. */
    ttlMs: number;
    /** The most entries kept. Storing one more drops the entry stored longest ago. */
    maxEntries: number;
    /** The clock, in milliseconds. Defaults to `Date.now`; a test passes its own. */
    now?: () => number;
}

/** One stored value and when it stops being reused. */
interface IExpiringCacheEntry<TValue> {
    value: TValue;
    expiresAt: number;
}

/**
 * Keeps values by key for a fixed time, up to a fixed number of entries.
 *
 * A stored value is handed back by reference to every caller that reads it,
 * so callers must treat it as read-only.
 *
 * @template TValue - What is stored. It must not include `undefined`, which
 *   `get` returns for a missing entry.
 */
export class ExpiringCache<TValue> {
    /** Entries in the order they were stored, so the first key is the oldest. */
    private readonly entries = new Map<string, IExpiringCacheEntry<TValue>>();

    /** The clock every expiry comparison uses. */
    private readonly now: () => number;

    /**
     * @param options - How long an entry lives, how many are kept, and the clock.
     */
    constructor(private readonly options: IExpiringCacheOptions) {
        this.now = options.now ?? Date.now;
    }

    /**
     * Read a stored value that is still inside its time.
     *
     * An entry whose time is up is removed here, so its memory is freed now
     * and not when the size limit eventually drops it.
     *
     * @param key - The key the value was stored under.
     * @returns The value, or undefined when none is stored or its time is up.
     */
    get(key: string): TValue | undefined {
        let value: TValue | undefined;
        const entry = this.entries.get(key);
        if (entry) {
            if (entry.expiresAt > this.now()) {
                value = entry.value;
            } else {
                this.entries.delete(key);
            }
        }
        return value;
    }

    /**
     * Store a value and drop the oldest entry when the cache is over its size.
     *
     * The key's entry is deleted before it is set, so a value stored again
     * moves to the end of the map and is the last to be dropped. One entry is
     * added per call, so dropping one keeps the cache at its size.
     *
     * @param key - The key to store the value under.
     * @param value - The value to reuse until its time is up.
     * @param ttlMs - How long to reuse this one value. A caller passes it
     *   when the value was built from something already partly through its
     *   own time, so the value must not be reused for the cache's full time.
     *   Defaults to the cache's own time.
     */
    set(key: string, value: TValue, ttlMs: number = this.options.ttlMs): void {
        this.entries.delete(key);
        this.entries.set(key, { value, expiresAt: this.now() + ttlMs });
        if (this.entries.size > this.options.maxEntries) {
            const oldest = this.entries.keys().next().value;
            if (oldest !== undefined) {
                this.entries.delete(oldest);
            }
        }
    }

    /**
     * Drop every entry.
     *
     * A caller uses this when something the stored values were built from
     * has changed, such as a setting, so no caller is served a value from
     * before the change.
     */
    clear(): void {
        this.entries.clear();
    }
}
