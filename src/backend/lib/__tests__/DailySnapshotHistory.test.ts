/**
 * @fileoverview Tests for `DailySnapshotHistory`.
 *
 * The collections behind it grow forever, so these tests pin that a refresh
 * reads only from the newest day already held, that callers share one read,
 * and that a failed read is not remembered.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IDatabaseService } from '@/types';
import { DailySnapshotHistory } from '../DailySnapshotHistory.js';

describe('DailySnapshotHistory', () => {
    const toArray = vi.fn();
    const aggregate = vi.fn((_pipeline: Array<Record<string, any>>) => ({ toArray }));
    let history: DailySnapshotHistory<'value'>;

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2027-01-01T18:00:00.000Z'));
        vi.clearAllMocks();
        toArray.mockResolvedValue([{ _id: '2026-12-31', value: 1 }, { _id: '2027-01-01', value: 2 }]);
        history = new DailySnapshotHistory({ getCollection: vi.fn(() => ({ aggregate })) } as unknown as IDatabaseService, {
            collection: 'snapshots',
            match: { network: 'mainnet' },
            fields: { value: 'parameters.value' }
        });
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('reads everything once and shares it between callers', async () => {
        const [first] = await Promise.all([history.read(), history.read()]);

        expect(first).toEqual([{ day: '2026-12-31', value: 1 }, { day: '2027-01-01', value: 2 }]);
        expect(aggregate).toHaveBeenCalledTimes(1);
        expect(aggregate.mock.calls[0][0][0].$match).toEqual({ network: 'mainnet' });
    });

    it('reads only from the newest held day afterwards, and replaces that day', async () => {
        await history.read();
        toArray.mockResolvedValue([{ _id: '2027-01-01', value: 3 }, { _id: '2027-01-02', value: 4 }]);
        history.invalidate();

        expect(await history.read()).toEqual([
            { day: '2026-12-31', value: 1 },
            { day: '2027-01-01', value: 3 },
            { day: '2027-01-02', value: 4 }
        ]);
        expect(aggregate.mock.calls[1][0][0].$match.fetchedAt).toEqual({ $gte: new Date('2027-01-01T00:00:00.000Z') });
    });

    it('refreshes by itself after ten minutes', async () => {
        await history.read();
        vi.advanceTimersByTime(600_001);
        await history.read();

        expect(aggregate).toHaveBeenCalledTimes(2);
    });

    it('reads again after a failure, keeping the days it had', async () => {
        await history.read();
        history.invalidate();
        toArray.mockRejectedValueOnce(new Error('Connection lost'));
        await expect(history.read()).rejects.toThrow('Connection lost');

        toArray.mockResolvedValue([]);
        await expect(history.read()).resolves.toHaveLength(2);
    });
});
