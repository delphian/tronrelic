/**
 * @fileoverview The assets the counterparty check follows when it traces funds.
 *
 * Tracing every token would multiply the reads for little gain, because
 * nearly all value on TRON moves as TRX or USDT. The check traces those two.
 */

/**
 * - `trx`: native TRX transfers.
 * - `usdt`: transfers of Tether's USDT TRC20 token.
 */
export type CounterpartyFlowAsset = 'trx' | 'usdt';
