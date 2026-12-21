/**
 * @fileoverview The time buckets every trend read on the traffic module
 * shares: how big a bucket is, how ClickHouse groups rows into it, what key it
 * goes by on the wire, and the zero-filled list of buckets that covers a
 * window.
 *
 * The overview trend, the redirect trend, and the goal trend each draw one
 * bar or point per bucket. They must agree on the bucket size and key, or two
 * charts on the same page over the same window would bucket the same hour
 * differently. Holding the rules here keeps them from drifting.
 *
 * Rules:
 * - A window of 48 hours or less is bucketed by hour, anything longer by day.
 *   A 24-hour window bucketed by day is a single bar and tells the reader
 *   nothing.
 * - Hour buckets are keyed by their ISO-8601 UTC start, day buckets by their
 *   `YYYY-MM-DD` UTC date.
 * - Every bucket in the window is present, with zeros where nothing happened,
 *   so a quiet period reads as "none" rather than as a missing segment.
 */

import { parseClickHouseDateTime64Utc } from '../../../lib/parseClickHouseDateTime64Utc.js';

/** The size of one trend bucket. */
export type TrendGranularity = 'hour' | 'day';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** Longest window that is still bucketed by hour. */
const HOURLY_WINDOW_MAX_MS = 48 * HOUR_MS;

/**
 * Choose the bucket size for a window.
 *
 * A window shorter than an hour, or one whose end is before its start, is
 * treated as one hour long, so the choice is always defined.
 *
 * @param since - Start of the window.
 * @param until - End of the window.
 * @returns `'hour'` for a window of 48 hours or less, else `'day'`.
 */
export function resolveTrendGranularity(since: Date, until: Date): TrendGranularity {
    const windowMs = Math.max(until.getTime() - since.getTime(), HOUR_MS);
    return windowMs <= HOURLY_WINDOW_MAX_MS ? 'hour' : 'day';
}

/**
 * The ClickHouse expression that groups a row into its bucket, so every trend
 * query groups the same way the zero-fill below expects.
 *
 * @param granularity - The bucket size the read resolved.
 * @param column - The timestamp column to bucket.
 * @returns A SQL expression to select and group by.
 */
export function trendBucketSql(granularity: TrendGranularity, column = 'timestamp'): string {
    return granularity === 'hour' ? `toStartOfHour(${column})` : `toDate(${column})`;
}

/**
 * Turn the bucket value ClickHouse returns into the key the zero-filled list
 * uses.
 *
 * `toStartOfHour` comes back in ClickHouse's own `YYYY-MM-DD HH:MM:SS` form,
 * which a browser would read as local time, so it is converted to ISO-8601
 * UTC. `toDate` already comes back as `YYYY-MM-DD`.
 *
 * @param granularity - The bucket size the query used.
 * @param raw - The bucket column of one result row.
 * @returns The bucket's key.
 */
export function trendBucketKey(granularity: TrendGranularity, raw: unknown): string {
    let key = String(raw);
    if (granularity === 'hour') {
        const date = parseClickHouseDateTime64Utc(key);
        if (!Number.isNaN(date.getTime())) {
            key = date.toISOString();
        }
    }
    return key;
}

/**
 * Build one empty point for every bucket in the window, oldest first, keyed
 * so a read can overlay its query rows with {@link trendBucketKey}.
 *
 * The first bucket is the one the window's start falls in, so a window that
 * starts at 14:35 begins with the 14:00 bucket.
 *
 * @param since - Start of the window.
 * @param until - End of the window.
 * @param granularity - The bucket size, from {@link resolveTrendGranularity}.
 * @param makePoint - Builds a zeroed point for one bucket key; the read
 *   decides which counts its points carry.
 * @returns The points by key, in time order. `Array.from(map.values())` is the
 *   series to return.
 */
export function buildTrendBuckets<T>(
    since: Date,
    until: Date,
    granularity: TrendGranularity,
    makePoint: (bucket: string) => T
): Map<string, T> {
    const stepMs = granularity === 'hour' ? HOUR_MS : DAY_MS;
    const firstMs = granularity === 'hour'
        ? Date.UTC(since.getUTCFullYear(), since.getUTCMonth(), since.getUTCDate(), since.getUTCHours())
        : Date.UTC(since.getUTCFullYear(), since.getUTCMonth(), since.getUTCDate());
    const buckets = new Map<string, T>();
    for (let ms = firstMs; ms <= until.getTime(); ms += stepMs) {
        const iso = new Date(ms).toISOString();
        const key = granularity === 'hour' ? iso : iso.split('T')[0]!;
        buckets.set(key, makePoint(key));
    }
    return buckets;
}
