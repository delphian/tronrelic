/**
 * @fileoverview The counterparty check's account source over TronGrid's `getaccount`.
 *
 * - `/wallet/getaccount` answers `{}` for an address with no account record.
 * - A deployed contract carries `type: 'Contract'`.
 * - `create_time` is epoch milliseconds; contracts may have none.
 * - The owner permission's weights and threshold arrive as JSON numbers. They
 *   are int64 on chain but stay far below 2^53 in practice, and the classifier
 *   compares them as BigInt from their decimal text.
 * - The call shares block sync's throttled request queue, so the check makes
 *   it once, and `CounterpartyCheckService` reuses the record for five minutes.
 */

import type { TronGridAccountResponse } from '../../blockchain/tron-grid.client.js';
import type { ICounterpartyAccountFacts } from './ICounterpartyAccountFacts.js';
import type { ICounterpartyAccountSource } from './ICounterpartyAccountSource.js';

/** The one TronGrid call this source needs, so a test can supply it. */
export interface ITronGridAccountReader {
    /**
     * @param address - The base58 address.
     * @returns The account, `{}` when it does not exist, or null when the call failed.
     */
    getAccount(address: string): Promise<TronGridAccountResponse | null>;
}

/**
 * Reads account facts from TronGrid.
 */
export class TronGridCounterpartyAccountSource implements ICounterpartyAccountSource {
    /**
     * @param client - The TronGrid client, sharing block sync's request queue.
     */
    constructor(private readonly client: ITronGridAccountReader) {}

    /**
     * Read and translate one account record.
     *
     * An empty record means the address was never activated. A record with no
     * owner permission is reported as such; the check treats it as the
     * default single-key permission.
     *
     * @param address - The base58 address.
     * @returns The facts, or null when TronGrid could not be reached.
     */
    async getAccountFacts(address: string): Promise<ICounterpartyAccountFacts | null> {
        const account = await this.client.getAccount(address);
        let facts: ICounterpartyAccountFacts | null = null;
        if (account) {
            const owner = account.owner_permission;
            facts = {
                exists: Object.keys(account).length > 0,
                contract: account.type === 'Contract',
                ...(typeof account.create_time === 'number' && account.create_time > 0 ? { createdAtMs: account.create_time } : {}),
                owner: owner
                    ? {
                        threshold: String(owner.threshold ?? 1),
                        keys: (owner.keys ?? []).map(key => ({ address: key.address ?? null, weight: String(key.weight) }))
                    }
                    : null
            };
        }
        return facts;
    }
}
