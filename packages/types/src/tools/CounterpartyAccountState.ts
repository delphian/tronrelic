/**
 * @fileoverview What kind of account sits at a checked address.
 *
 * A mistyped or made-up address is usually not activated, and a contract
 * address usually cannot hand back TRX or tokens sent to it by mistake. Both
 * are worth saying before a visitor sends anything.
 */

/**
 * - `not-activated`: the address has never received anything, so the chain
 *   holds no account for it.
 * - `contract`: the address is a smart contract.
 * - `account`: an ordinary activated account.
 */
export type CounterpartyAccountState = 'not-activated' | 'contract' | 'account';
