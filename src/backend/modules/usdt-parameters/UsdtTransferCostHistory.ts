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

/**
 * Extend the earlier changes with every change found in the recorded days.
 *
 * @param days - Recorded days, oldest first.
 * @returns Every change, and the newest recorded day. With nothing recorded
 *   yet, the history ends on the day of the last earlier change.
 */
export function buildTransferCostHistory(days: readonly ITransferCostDay[]): IUsdtTransferCostHistory {
    const steps = [...STEPS_BEFORE_RECORDS];
    for (const { day, transferEnergy, energyPriceSun } of days) {
        const current = steps[steps.length - 1];
        if (day > current.from && (transferEnergy !== current.transferEnergy || energyPriceSun !== current.energyPriceSun)) {
            steps.push(toStep(day, transferEnergy, energyPriceSun));
        }
    }
    return { steps, asOf: days[days.length - 1]?.day ?? steps[steps.length - 1].from };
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
        return buildTransferCostHistory(days);
    }
}
