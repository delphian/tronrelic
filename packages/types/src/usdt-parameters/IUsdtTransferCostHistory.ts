/**
 * @fileoverview How the cost of a USDT transfer without rented energy changed
 * over the years, as `GET /api/usdt-parameters/transfer-cost-history` serves
 * it.
 */
import type { IUsdtTransferCostStep } from './IUsdtTransferCostStep.js';

/**
 * Every change in the cost of a standard USDT transfer since December 2022.
 *
 * Only changes are listed, because the cost normally moves when a TRON
 * governance vote takes effect and is flat in between.
 */
export interface IUsdtTransferCostHistory {
    /** The changes, oldest first. The last is the cost now. Never empty. */
    steps: IUsdtTransferCostStep[];

    /** The newest UTC day the last step is known to hold for, as `YYYY-MM-DD`, which is where a graph of the steps ends. */
    asOf: string;
}
