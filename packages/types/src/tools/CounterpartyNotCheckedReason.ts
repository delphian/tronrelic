/**
 * @fileoverview Why one counterparty check signal did not run.
 *
 * Each reason calls for a different message. A visitor who is signed out can
 * fix it by signing in, a used-up hourly quota cannot be fixed by retrying
 * now, and a disabled source is the operator's choice, so the backend names
 * the reason instead of sending free text.
 */

/**
 * - `sign-in`: the check reads chain data, which only signed-in visitors get.
 * - `disabled`: an administrator switched the source off.
 * - `not-configured`: the source needs an API key that is not set.
 * - `unavailable`: the data source cannot be reached on this deployment now.
 * - `quota`: the visitor used up their hourly allowance of chain reads.
 * - `busy`: too many checks were running at once.
 * - `too-large`: the address is too busy to read in the time allowed.
 * - `incomplete-history`: the stored chain data holds no blocks for the
 *   period the signal needs, so an empty result would say nothing about the
 *   address.
 * - `failed`: anything else; the details are in the server log.
 * - `not-applicable`: the check has no meaning here, such as key control on
 *   an address that has never been activated.
 */
export type CounterpartyNotCheckedReason =
    | 'sign-in'
    | 'disabled'
    | 'not-configured'
    | 'unavailable'
    | 'quota'
    | 'busy'
    | 'too-large'
    | 'incomplete-history'
    | 'failed'
    | 'not-applicable';
