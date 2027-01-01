/**
 * @fileoverview Tests for `ChainParametersService.getStakingHistory`.
 *
 * Reading and caching the days is covered by the `DailySnapshotHistory`
 * tests. These pin what the service adds: which snapshots count, the unit
 * conversion, cutting to a length, and refreshing after a new snapshot.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IChainParameters, IDatabaseService } from '@/types';
import { resetChainParametersService } from '../../../tests/vitest/helpers/chain-parameters.js';
import { ChainParametersService } from '../chain-parameters.service.js';

/** The instant every test runs at. */
const NOW = new Date('2027-01-01T18:00:00.000Z');

/**
 * Build one aggregation row, with the staked amounts in SUN as stored.
 *
 * @param day - The UTC day.
 * @returns The row, with the same figures for every day.
 */
function row(day: string) {
    return {
        _id: day,
        totalFrozenForEnergy: 18_000_000_000_000_000,
        totalFrozenForBandwidth: 27_000_000_000_000_000,
        energyPerTrx: 10,
        bandwidthPerTrx: 1.6
    };
}

describe('ChainParametersService.getStakingHistory', () => {
    const toArray = vi.fn();
    const aggregate = vi.fn((_pipeline: Array<Record<string, any>>) => ({ toArray }));

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(NOW);
        vi.clearAllMocks();
        resetChainParametersService();
        toArray.mockResolvedValue([row('2025-11-29'), row('2026-12-02'), row('2027-01-01')]);
        ChainParametersService.setDependencies({
            registerModel: vi.fn(),
            getCollection: vi.fn(() => ({ aggregate }))
        } as unknown as IDatabaseService);
    });

    afterEach(() => {
        vi.useRealTimers();
        resetChainParametersService();
    });

    it('converts SUN to TRX and keeps only the days asked for', async () => {
        const history = await ChainParametersService.getInstance().getStakingHistory(30);

        expect(history.map(point => point.day)).toEqual(['2026-12-02', '2027-01-01']);
        expect(history[1]).toEqual({
            day: '2027-01-01',
            stakedForEnergyTrx: 18_000_000_000,
            stakedForBandwidthTrx: 27_000_000_000,
            energyPerTrx: 10,
            bandwidthPerTrx: 1.6
        });
    });

    it('returns everything recorded when no length is given', async () => {
        await expect(ChainParametersService.getInstance().getStakingHistory()).resolves.toHaveLength(3);
    });

    /** The length comes from a public query string, and a date that far back cannot be represented. */
    it('returns everything recorded for a length no date can express', async () => {
        await expect(ChainParametersService.getInstance().getStakingHistory(1_000_000_000)).resolves.toHaveLength(3);
    });

    /** Early builds stored a fixed estimate for energy and no bandwidth total, which would draw a drop that never happened. */
    it('leaves out snapshots with no bandwidth total', async () => {
        await ChainParametersService.getInstance().getStakingHistory(30);

        expect(aggregate.mock.calls[0][0][0].$match).toMatchObject({
            network: 'mainnet',
            'parameters.totalFrozenForBandwidth': { $gt: 0 }
        });
    });

    it('answers every length from one read until a new snapshot arrives', async () => {
        const service = ChainParametersService.getInstance();
        await Promise.all([service.getStakingHistory(30), service.getStakingHistory()]);
        expect(aggregate).toHaveBeenCalledTimes(1);

        service.primeCache({} as IChainParameters);
        await service.getStakingHistory(30);
        expect(aggregate).toHaveBeenCalledTimes(2);
    });
});
