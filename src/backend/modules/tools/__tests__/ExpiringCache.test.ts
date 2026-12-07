/// <reference types="vitest" />

/**
 * @fileoverview Unit tests for the expiring, size-capped cache the fees paid
 * check and the counterparty check share.
 *
 * Both checks rely on the same three rules: an entry is reused only inside
 * its time, the cache never grows past its size, and the entry stored longest
 * ago is the one dropped. Each test moves its own clock, so no test waits on
 * a real timer.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { ExpiringCache } from '../lib/ExpiringCache.js';

/** How long an entry lives in these tests. */
const TTL_MS = 1_000;

describe('ExpiringCache', () => {
    /** The cache's clock, moved by each test. */
    let clock: number;
    let cache: ExpiringCache<string>;

    beforeEach(() => {
        clock = 10_000;
        cache = new ExpiringCache<string>({ ttlMs: TTL_MS, maxEntries: 2, now: () => clock });
    });

    it('returns nothing for a key that was never stored', () => {
        expect(cache.get('a')).toBeUndefined();
    });

    it('returns a stored value until its time is up, and nothing from then on', () => {
        cache.set('a', 'first');

        clock += TTL_MS - 1;
        expect(cache.get('a')).toBe('first');

        clock += 1;
        expect(cache.get('a')).toBeUndefined();
    });

    it('drops the entry stored longest ago when it is over its size', () => {
        cache.set('a', 'first');
        cache.set('b', 'second');
        cache.set('c', 'third');

        expect(cache.get('a')).toBeUndefined();
        expect(cache.get('b')).toBe('second');
        expect(cache.get('c')).toBe('third');
    });

    /**
     * A value stored again is the newest entry. Dropping by the time of the
     * first store would throw away the answer that was just refreshed.
     */
    it('treats a value stored again as the newest entry, with a fresh time', () => {
        cache.set('a', 'first');
        cache.set('b', 'second');
        clock += TTL_MS - 1;
        cache.set('a', 'refreshed');
        cache.set('c', 'third');

        expect(cache.get('b')).toBeUndefined();
        expect(cache.get('a')).toBe('refreshed');

        clock += TTL_MS - 1;
        expect(cache.get('a')).toBe('refreshed');
    });

    /**
     * A caller shortens one value's time when the value was built from
     * something already partly through its own time.
     */
    it('reuses a value stored with its own shorter time only for that time', () => {
        cache.set('a', 'first', 100);

        clock += 99;
        expect(cache.get('a')).toBe('first');

        clock += 1;
        expect(cache.get('a')).toBeUndefined();
    });

    it('returns nothing once it has been cleared', () => {
        cache.set('a', 'first');
        cache.set('b', 'second');
        cache.clear();

        expect(cache.get('a')).toBeUndefined();
        expect(cache.get('b')).toBeUndefined();
    });
});
