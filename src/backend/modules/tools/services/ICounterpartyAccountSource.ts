/**
 * @fileoverview Where the counterparty check reads an address's live account record.
 *
 * The chain data in ClickHouse covers 21 days, so it cannot say whether an
 * account exists, how old it is, or who controls it today. Those facts come
 * from a live node instead, behind this interface so tests can fake them.
 */

import type { ICounterpartyAccountFacts } from './ICounterpartyAccountFacts.js';

/**
 * Reads one account's live record.
 */
export interface ICounterpartyAccountSource {
    /**
     * Read the account behind an address.
     *
     * @param address - The base58 address.
     * @returns The facts, or null when the lookup failed, which is different
     *          from an account that does not exist.
     */
    getAccountFacts(address: string): Promise<ICounterpartyAccountFacts | null>;
}
