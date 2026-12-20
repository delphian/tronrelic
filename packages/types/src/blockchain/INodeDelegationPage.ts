import type { INodeDelegation } from './INodeDelegation.js';
import type { INodePage } from './INodePage.js';

/**
 * A page of one account's current delegations, in both directions.
 *
 * The node lists an account's delegation counterparties in one reply and then
 * answers each pair separately, so an account that lends to thousands of
 * others is read a page of counterparties at a time. The counts cover every
 * counterparty, so a caller knows how many pages remain. Delegations the
 * account makes come first, then those it receives.
 */
export interface INodeDelegationPage extends INodePage<INodeDelegation> {
    /** Base58 address the delegations were read for. */
    address: string;
    /** How many accounts this account delegates to. */
    delegatedToCount: number;
    /** How many accounts delegate to this account. */
    receivedFromCount: number;
}
