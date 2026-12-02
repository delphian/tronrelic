/**
 * @fileoverview Tests for `SanctionsRequestMonitor` and its store: one warning
 * per source and code per quiet window, the hourly ceiling and its single
 * "suppressed" line, no warning for unknown locations or with logging off,
 * no address in the log, and the memory fallback when Redis fails.
 */

import { describe, it, expect, vi } from 'vitest';
import type { ISanctionsState } from '@/types';
import { SanctionsRequestMonitor, type ISanctionsMonitoredRequest } from '../services/sanctions-request-monitor.js';
import { SanctionsMonitorStore, type ISanctionsMonitorRedis } from '../services/sanctions-monitor-store.js';
import type { ISanctionsLogSettings } from '../services/sanctions.service.js';

/** A decision matching the country list, as `resolveRequest` returns it. */
const IRAN: ISanctionsState = { restricted: true, reason: 'country', matched: 'IR', country: 'IR', region: null };

/** Settings with a short window and ceiling so tests reach both. */
const SETTINGS: ISanctionsLogSettings = { logRestrictedRequests: true, logWindowMinutes: 10, logMaxPerHour: 2 };

/**
 * Build a monitor over an in-memory store with a movable clock.
 *
 * @param state - What `resolveRequest` answers.
 * @param settings - What `getLogSettings` answers.
 * @returns The monitor, its logger spies, and a function that moves the clock.
 */
function createMonitor(state: ISanctionsState = IRAN, settings: ISanctionsLogSettings = SETTINGS) {
    let clock = 1_700_000_000_000;
    const now = () => clock;
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), child: vi.fn() } as any;
    const monitor = new SanctionsRequestMonitor({
        sanctions: { resolveRequest: vi.fn(async () => state), getLogSettings: vi.fn(async () => settings) },
        store: new SanctionsMonitorStore(null, logger, now),
        sourceHashSalt: 'salt',
        logger,
        now
    });
    return { monitor, logger, advance: (ms: number) => { clock += ms; } };
}

/**
 * A request from one address.
 *
 * @param ip - The visitor address.
 * @returns The request as the middleware reads it.
 */
function requestFrom(ip: string): ISanctionsMonitoredRequest {
    return { headers: { referer: 'https://example.com/resource-markets?ref=abc' }, ip, method: 'POST', path: '/api/traffic/page-view' };
}

describe('SanctionsRequestMonitor', () => {
    it('logs one warning per source and code per window, however many requests the visit sends', async () => {
        const { monitor, logger, advance } = createMonitor();
        for (let index = 0; index < 30; index += 1) {
            await monitor.observe(requestFrom('203.0.113.5'));
        }
        // Another address in the same /24 is the same source.
        await monitor.observe(requestFrom('203.0.113.77'));
        expect(logger.warn).toHaveBeenCalledTimes(1);

        advance(10 * 60_000);
        await monitor.observe(requestFrom('203.0.113.5'));
        expect(logger.warn).toHaveBeenCalledTimes(2);
    });

    it('stops at the hourly ceiling with one line saying the rest are suppressed', async () => {
        const { monitor, logger } = createMonitor();
        for (const ip of ['198.51.100.1', '198.51.101.1', '198.51.102.1', '198.51.103.1', '198.51.104.1']) {
            await monitor.observe(requestFrom(ip));
        }
        const messages = logger.warn.mock.calls.map((call: unknown[]) => call[1]);
        expect(messages).toHaveLength(3);
        expect(messages[2]).toContain('reached the hourly limit');
    });

    it('logs the hashed source, the API path, and the page path, never the address or a query string', async () => {
        const { monitor, logger } = createMonitor();
        await monitor.observe(requestFrom('203.0.113.5'));
        const [fields, message] = logger.warn.mock.calls[0];
        expect(message).toBe('Request from a sanctioned location (IR)');
        expect(fields).toMatchObject({ matched: 'IR', path: '/api/traffic/page-view', page: '/resource-markets' });
        expect(fields.source).toMatch(/^[0-9a-f]{16}$/);
        expect(JSON.stringify(fields)).not.toContain('203.0.113');
    });

    it('logs nothing for an unknown location, an unlisted request, or with logging switched off', async () => {
        const unknown = createMonitor({ restricted: true, reason: 'unknown-location', matched: null, country: null, region: null });
        await unknown.monitor.observe(requestFrom('203.0.113.5'));
        expect(unknown.logger.warn).not.toHaveBeenCalled();

        const allowed = createMonitor({ restricted: false, reason: null, matched: null, country: 'DE', region: 'DE-BE' });
        await allowed.monitor.observe(requestFrom('203.0.113.5'));
        expect(allowed.logger.warn).not.toHaveBeenCalled();

        const off = createMonitor(IRAN, { ...SETTINGS, logRestrictedRequests: false });
        await off.monitor.observe(requestFrom('203.0.113.5'));
        expect(off.logger.warn).not.toHaveBeenCalled();
    });

    it('never rejects, and reports its own failure once rather than per request', async () => {
        const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), child: vi.fn() } as any;
        const monitor = new SanctionsRequestMonitor({
            sanctions: { resolveRequest: vi.fn(async () => { throw new Error('database down'); }), getLogSettings: vi.fn() },
            store: new SanctionsMonitorStore(null, logger),
            sourceHashSalt: 'salt',
            logger
        });
        await expect(monitor.observe(requestFrom('203.0.113.5'))).resolves.toBeUndefined();
        await monitor.observe(requestFrom('203.0.113.5'));
        expect(logger.error).toHaveBeenCalledTimes(1);
    });
});

describe('SanctionsMonitorStore', () => {
    /**
     * Guards the hourly ceiling during a Redis outage: the memory fallback
     * evicts its oldest markers once full, and the hour counter must not be
     * among them, or the count restarts and another hour of warnings is let through.
     */
    it('keeps the hourly counter when the memory fallback evicts markers', async () => {
        const store = new SanctionsMonitorStore(null, { warn: vi.fn() } as any);
        expect(await store.increment('hour:1', 3600)).toBe(1);
        for (let index = 0; index < 10_050; index += 1) {
            await store.claim(`seen:IR:${index}`, 3600);
        }
        expect(await store.increment('hour:1', 3600)).toBe(2);
    });

    it('claims through Redis with SET NX and an expiry', async () => {
        const redis: ISanctionsMonitorRedis = {
            set: vi.fn(async () => 'OK' as const),
            incr: vi.fn(async () => 1),
            expire: vi.fn(async () => 1)
        };
        const store = new SanctionsMonitorStore(redis, { warn: vi.fn() } as any);
        expect(await store.claim('seen:IR:abc', 600)).toBe(true);
        expect(redis.set).toHaveBeenCalledWith('sanctions:monitor:seen:IR:abc', '1', 'EX', 600, 'NX');
    });

    it('falls back to memory when Redis fails, and reports the outage once', async () => {
        const redis: ISanctionsMonitorRedis = {
            set: vi.fn(async () => { throw new Error('connection refused'); }),
            incr: vi.fn(async () => { throw new Error('connection refused'); }),
            expire: vi.fn()
        };
        const logger = { warn: vi.fn() } as any;
        const store = new SanctionsMonitorStore(redis, logger);
        expect(await store.claim('seen:IR:abc', 600)).toBe(true);
        expect(await store.claim('seen:IR:abc', 600)).toBe(false);
        expect(await store.increment('hour:1', 3600)).toBe(1);
        expect(await store.increment('hour:1', 3600)).toBe(2);
        expect(logger.warn).toHaveBeenCalledTimes(1);
    });
});
