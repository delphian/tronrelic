/**
 * @fileoverview Which of four answers a fees paid check gives.
 *
 * The check's page words each answer differently, so the backend names the
 * case instead of leaving the page to work it out from the figures.
 */

/**
 * The outcome of one fees paid check.
 *
 * - `burned`: the wallet burned TRX to pay for energy.
 * - `covered`: the wallet signed contract calls and burned no TRX for energy.
 * - `quiet`: the wallet signed no contract calls in the stored history.
 * - `inactive`: no account exists at the address.
 */
export type FeesPaidStatus = 'burned' | 'covered' | 'quiet' | 'inactive';
