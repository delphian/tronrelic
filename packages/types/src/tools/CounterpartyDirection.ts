/**
 * @fileoverview Which way money will move between the visitor and the
 * address being checked.
 *
 * The same finding matters differently in each direction. Sending to a
 * contract address usually loses the funds, while receiving from one is
 * normal. Funds arriving from a sanctioned source can be frozen in the
 * visitor's wallet, while funds sent to one are gone. The check uses the
 * direction to grade some signals and to order the results.
 */

/**
 * - `send`: the visitor is about to send funds to the address.
 * - `receive`: the visitor is about to accept funds from the address.
 */
export type CounterpartyDirection = 'send' | 'receive';
