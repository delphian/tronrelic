/**
 * @fileoverview The separate checks the counterparty check runs.
 *
 * Each signal is reported on its own, with its own level and reason, so a
 * visitor can see which finding drove the verdict and which checks could not
 * run. The frontend keys its copy on these ids.
 */

/**
 * - `risk-tags`: the address carries a sanctions or freeze tag.
 * - `account`: whether the address is activated, a contract, and how old it is.
 * - `control`: who holds the keys that control the account.
 * - `tronscan`: TronScan's own security flags for the address.
 * - `direct-exposure`: the address traded directly with flagged addresses.
 * - `flow-exposure`: funds reach flagged addresses within two hops.
 * - `impersonation`: the address looks like another address its contacts use.
 * - `permission-changes`: the account's keys changed recently.
 */
export type CounterpartySignalId =
    | 'risk-tags'
    | 'account'
    | 'control'
    | 'tronscan'
    | 'direct-exposure'
    | 'flow-exposure'
    | 'impersonation'
    | 'permission-changes';
