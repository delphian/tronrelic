/**
 * @fileoverview Tests for the USDT transfer cost history: how recorded days
 * extend the changes entered from TRON's governance record, and how the two
 * collections are joined.
 */

import { describe, expect, it, vi } from 'vitest';
import type { IDatabaseService } from '@/types';
import { buildTransferCostHistory, UsdtTransferCostHistory } from '../UsdtTransferCostHistory.js';

describe('buildTransferCostHistory', () => {
    it('adds no step while the recorded values match the last earlier change', () => {
        const history = buildTransferCostHistory([
            { day: '2025-10-13', transferEnergy: 64_285, energyPriceSun: 100 },
            { day: '2027-01-01', transferEnergy: 64_285, energyPriceSun: 100 }
        ], '2027-01-01');

        expect(history.steps.map(step => [step.from, Number(step.costTrx.toFixed(2)), step.proposalId])).toEqual([
            ['2022-12-04', 6.15, 79],
            ['2023-02-05', 13.4, 83],
            ['2024-09-19', 13.5, 95],
            ['2025-08-29', 6.43, 104]
        ]);
        expect(history.asOf).toBe('2027-01-01');
    });

    it('adds a step, with no proposal, on the first day a recorded value differs', () => {
        const history = buildTransferCostHistory([
            { day: '2027-02-01', transferEnergy: 64_285, energyPriceSun: 100 },
            { day: '2027-02-02', transferEnergy: 64_285, energyPriceSun: 50 },
            { day: '2027-02-03', transferEnergy: 64_285, energyPriceSun: 50 }
        ], '2027-02-04');

        expect(history.steps).toHaveLength(5);
        expect(history.steps[4]).toEqual({ from: '2027-02-02', transferEnergy: 64_285, energyPriceSun: 50, costTrx: 3.21425 });
    });

    /** These are the stored readings that drew a one-day doubling of the cost on the markets page. */
    it('ignores a value the next recorded day does not repeat', () => {
        const history = buildTransferCostHistory([
            { day: '2025-10-20', transferEnergy: 64_285, energyPriceSun: 100 },
            { day: '2025-10-21', transferEnergy: 130_285, energyPriceSun: 100 },
            { day: '2025-10-22', transferEnergy: 64_285, energyPriceSun: 100 }
        ], '2025-10-23');

        expect(history.steps).toHaveLength(4);
    });

    /** The same wrong readings as a visitor would have met them at 01:00 on the 22nd, before they were corrected. */
    it('ignores a value repeated only by the unfinished current day', () => {
        const history = buildTransferCostHistory([
            { day: '2025-10-20', transferEnergy: 64_285, energyPriceSun: 100 },
            { day: '2025-10-21', transferEnergy: 130_285, energyPriceSun: 100 },
            { day: '2025-10-22', transferEnergy: 130_285, energyPriceSun: 100 }
        ], '2025-10-22');

        expect(history.steps).toHaveLength(4);
        expect(history.asOf).toBe('2025-10-20');
    });

    it('waits for a second day before reporting a change', () => {
        const history = buildTransferCostHistory([
            { day: '2027-02-01', transferEnergy: 64_285, energyPriceSun: 100 },
            { day: '2027-02-02', transferEnergy: 64_285, energyPriceSun: 50 }
        ], '2027-02-03');

        expect(history.steps).toHaveLength(4);
        expect(history.asOf).toBe('2027-02-01');
    });

    it('ends on the last earlier change when nothing is recorded', () => {
        expect(buildTransferCostHistory([], '2027-01-01').asOf).toBe('2025-08-29');
    });
});

describe('UsdtTransferCostHistory', () => {
    it('joins the two collections by day and skips a day missing either value', async () => {
        const rows: Record<string, unknown[]> = {
            usdtParameters: [
                { _id: '2027-01-01', transferEnergy: 64_285 },
                { _id: '2027-01-02', transferEnergy: 70_000 }
            ],
            chainParameters: [{ _id: '2027-01-01', energyPriceSun: 100 }]
        };
        const database = {
            getCollection: vi.fn((name: string) => ({ aggregate: () => ({ toArray: async () => rows[name] }) }))
        } as unknown as IDatabaseService;

        const history = await new UsdtTransferCostHistory(database).read();

        expect(history.asOf).toBe('2027-01-01');
        expect(history.steps).toHaveLength(4);
    });
});
