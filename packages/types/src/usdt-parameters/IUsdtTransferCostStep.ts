/**
 * @fileoverview One period during which a USDT transfer cost the same, as
 * `GET /api/usdt-parameters/transfer-cost-history` serves it.
 */

/**
 * What a standard USDT transfer burned in TRX for its energy, from one UTC day
 * until the next step.
 *
 * "Standard" means the recipient already holds USDT. The figures are for a
 * wallet with no staked or rented energy, and leave out bandwidth, which most
 * wallets cover from their free daily allowance.
 */
export interface IUsdtTransferCostStep {
    /** The UTC day this cost took effect, as `YYYY-MM-DD`. */
    from: string;

    /** Energy the transfer used, including any surcharge TRON added for a busy contract. */
    transferEnergy: number;

    /** What the network burned for each unit of energy, in SUN. */
    energyPriceSun: number;

    /** The two multiplied, in TRX. */
    costTrx: number;

    /** The TRON governance proposal that caused the step. Absent for a step found in our own readings, which do not record why a value changed. */
    proposalId?: number;
}
