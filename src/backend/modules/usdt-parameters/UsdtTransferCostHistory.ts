/**
 * @fileoverview Works out how the TRX burned by a USDT transfer changed over
 * time, for the energy markets page.
 *
 * The cost is the transfer's energy times the network's price per unit of
 * energy. TronRelic has recorded both since 2025-10-13. The changes before
 * that are entered here once, from TRON's own records:
 * - Prices and their dates: TronGrid `wallet/getenergyprices`.
 * - Causes: the approved proposals in `wallet/listproposals`.
 * - Energy: receipts of real transfers on both sides of each change, where
 *   the transfer's own work is 14,650 energy throughout and the rest is the
 *   surcharge TRON adds for a busy contract (`energy_penalty_total`).
 */

import type { IDatabaseService, IUsdtTransferCostHistory, IUsdtTransferCostStep } from '@/types';
import { DailySnapshotHistory } from '../../lib/DailySnapshotHistory.js';

/** SUN in one TRX. */
const SUN_PER_TRX = 1_000_000;

/** One recorded day's two inputs to the cost. */
export interface ITransferCostDay {
    /** The UTC day, as `YYYY-MM-DD`. */
    day: string;
    transferEnergy: number;
    energyPriceSun: number;
}

/**
 * Build a step from its inputs, so the cost is worked out in one place.
 *
 * @param from - UTC day it took effect.
 * @param transferEnergy - Energy a standard transfer used.
 * @param energyPriceSun - SUN burned per unit of energy.
 * @param proposalId - The proposal behind it, when known.
 * @returns The step.
 */
function toStep(from: string, transferEnergy: number, energyPriceSun: number, proposalId?: number): IUsdtTransferCostStep {
    return {
        from,
        transferEnergy,
        energyPriceSun,
        costTrx: (transferEnergy * energyPriceSun) / SUN_PER_TRX,
        ...(proposalId === undefined ? {} : { proposalId })
    };
}

/**
 * The changes from before TronRelic recorded these values. They are finished
 * history and never need updating: every later change is found in the
 * recorded readings. Never use them as current values.
 */
const STEPS_BEFORE_RECORDS: readonly IUsdtTransferCostStep[] = [
    toStep('2022-12-04', 14_650, 420, 79),
    toStep('2023-02-05', 31_895, 420, 83),
    toStep('2024-09-19', 64_285, 210, 95),
    toStep('2025-08-29', 64_285, 100, 104)
];

/** Compare both inputs rather than the cost, because two changes that cancel out are still a change to show. */
function hasSameInputs(
    a: Pick<ITransferCostDay, 'transferEnergy' | 'energyPriceSun'>,
    b: Pick<ITransferCostDay, 'transferEnergy' | 'energyPriceSun'>
): boolean {
    return a.transferEnergy === b.transferEnergy && a.energyPriceSun === b.energyPriceSun;
}

/**
 * Extend the earlier changes with every change found in the recorded days.
 *
 * A change counts only once the next recorded day has ended with the same
 * values, because a stored reading can be wrong for hours. The readings from
 * 2025-10-21 19:50 to 2025-10-22 04:10 UTC hold the energy of a transfer to a
 * first-time recipient as the standard figure, so until 04:10 the unfinished
 * second day agreed with the first. A real change comes from a TRON vote and
 * lasts, so this reports it late and never misses it.
 *
 * @param days - Recorded days, oldest first.
 * @param today - The current UTC day, as `YYYY-MM-DD`, which cannot confirm a
 *   change because its last reading is not in yet.
 * @returns Every change, and the newest recorded day that still matches the
 *   last one, so an unconfirmed day is never given the old cost. With no
 *   matching day, the history ends on the day of the last change.
 */
export function buildTransferCostHistory(days: readonly ITransferCostDay[], today: string): IUsdtTransferCostHistory {
    const steps = [...STEPS_BEFORE_RECORDS];
    for (const [index, entry] of days.entries()) {
        const current = steps[steps.length - 1];
        const next = days[index + 1];
        const isConfirmed = next !== undefined && next.day < today && hasSameInputs(entry, next);
        if (entry.day > current.from && !hasSameInputs(entry, current) && isConfirmed) {
            steps.push(toStep(entry.day, entry.transferEnergy, entry.energyPriceSun));
        }
    }
    const last = steps[steps.length - 1];
    const lastMatching = days.filter(entry => hasSameInputs(entry, last)).pop();
    return { steps, asOf: lastMatching?.day ?? last.from };
}

/**
 * Reads the recorded energy and price for each day and builds the history.
 *
 * The two values are stored by separate jobs in separate collections, so each
 * has its own daily reader and the days are joined here.
 */
export class UsdtTransferCostHistory {
    private readonly transferEnergy: DailySnapshotHistory<'transferEnergy'>;
    private readonly energyPrice: DailySnapshotHistory<'energyPriceSun'>;

    /**
     * @param database - Database service both collections are read through.
     */
    constructor(database: IDatabaseService) {
        this.transferEnergy = new DailySnapshotHistory(database, {
            collection: 'usdtParameters',
            match: { network: 'mainnet', 'parameters.standardTransferEnergy': { $gt: 0 } },
            fields: { transferEnergy: 'parameters.standardTransferEnergy' }
        });
        this.energyPrice = new DailySnapshotHistory(database, {
            collection: 'chainParameters',
            match: { network: 'mainnet', 'parameters.energyFee': { $gt: 0 } },
            fields: { energyPriceSun: 'parameters.energyFee' }
        });
    }

    /**
     * Return the history up to the newest recorded day.
     *
     * A day missing either value is skipped, because its cost is not known.
     *
     * @returns Every change in the cost, and how far the last one is known to hold.
     * @throws The database error when either read fails.
     */
    public async read(): Promise<IUsdtTransferCostHistory> {
        const [energies, prices] = await Promise.all([this.transferEnergy.read(), this.energyPrice.read()]);
        const priceByDay = new Map(prices.map(entry => [entry.day, entry.energyPriceSun]));
        const days: ITransferCostDay[] = [];
        for (const { day, transferEnergy } of energies) {
            const energyPriceSun = priceByDay.get(day);
            if (energyPriceSun !== undefined) {
                days.push({ day, transferEnergy, energyPriceSun });
            }
        }
        return buildTransferCostHistory(days, new Date().toISOString().slice(0, 10));
    }
}
