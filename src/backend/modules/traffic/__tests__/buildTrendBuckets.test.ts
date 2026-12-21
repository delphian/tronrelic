/// <reference types="vitest" />

/**
 * @fileoverview Tests for the bucket rules the traffic module's trend reads
 * share. The overview, redirect, and goal charts sit on the same page over the
 * same window, so a change to the bucket size, key, or zero-fill must show up
 * here rather than as two charts that disagree about the same hour.
 */

import { describe, it, expect } from 'vitest';
import {
    buildTrendBuckets,
    resolveTrendGranularity,
    trendBucketKey,
    trendBucketSql
} from '../services/buildTrendBuckets.js';

describe('buildTrendBuckets', () => {
    it('buckets by hour up to 48 hours and by day beyond', () => {
        const since = new Date('2026-11-01T00:00:00.000Z');
        expect(resolveTrendGranularity(since, new Date('2026-11-03T00:00:00.000Z'))).toBe('hour');
        expect(resolveTrendGranularity(since, new Date('2026-11-03T00:00:01.000Z'))).toBe('day');
    });

    it('treats an inverted window as one hour long', () => {
        expect(resolveTrendGranularity(new Date('2026-11-02T00:00:00.000Z'), new Date('2026-11-01T00:00:00.000Z'))).toBe('hour');
    });

    it('groups rows with the expression that matches the granularity', () => {
        expect(trendBucketSql('hour')).toBe('toStartOfHour(timestamp)');
        expect(trendBucketSql('day', 'ts')).toBe('toDate(ts)');
    });

    it('keys an hour bucket as ISO-8601 UTC and leaves a day bucket as its date', () => {
        expect(trendBucketKey('hour', '2026-11-01 03:00:00')).toBe('2026-11-01T03:00:00.000Z');
        expect(trendBucketKey('day', '2026-11-01')).toBe('2026-11-01');
    });

    it('starts at the bucket the window start falls in and covers the window end', () => {
        const buckets = buildTrendBuckets(
            new Date('2026-11-01T14:35:00.000Z'),
            new Date('2026-11-01T16:10:00.000Z'),
            'hour',
            key => ({ bucket: key, n: 0 })
        );
        expect([...buckets.keys()]).toEqual([
            '2026-11-01T14:00:00.000Z',
            '2026-11-01T15:00:00.000Z',
            '2026-11-01T16:00:00.000Z'
        ]);
    });

    it('lists one day bucket per UTC day, oldest first', () => {
        const buckets = buildTrendBuckets(
            new Date('2026-11-01T22:00:00.000Z'),
            new Date('2026-11-04T01:00:00.000Z'),
            'day',
            key => key
        );
        expect([...buckets.values()]).toEqual(['2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04']);
    });
});
