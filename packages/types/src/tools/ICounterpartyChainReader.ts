/**
 * @fileoverview The chain reads behind the counterparty check.
 *
 * The tools module depends on this interface rather than on the blockchain
 * module's query code, so the check can be tested with a fake and the SQL
 * stays in the blockchain module beside the AI tools that share it. Each
 * method returns a read that succeeded or failed with a reason. None of them
 * throws for a read that failed.
 */

import type { CounterpartyChainRead } from './CounterpartyChainRead.js';
import type { ICounterpartyChainQuery } from './ICounterpartyChainQuery.js';
import type { ICounterpartyContactsRead } from './ICounterpartyContactsRead.js';
import type { ICounterpartyFlowRead } from './ICounterpartyFlowRead.js';
import type { ICounterpartyLookalikeMatch } from './ICounterpartyLookalikeMatch.js';
import type { ICounterpartyPermissionChangesDetail } from './ICounterpartyPermissionChangesDetail.js';

/**
 * Reads one address's chain history for the counterparty check.
 */
export interface ICounterpartyChainReader {
    /** How many days of chain data are stored, which is as far back as any read reaches. */
    readonly retentionDays: number;

    /**
     * Read the address's busiest direct counterparties with transfer counts.
     *
     * @param query - The address and quota key.
     * @returns The counterparties, or why they could not be read.
     */
    contacts(query: ICounterpartyChainQuery): Promise<CounterpartyChainRead<ICounterpartyContactsRead>>;

    /**
     * Trace TRX and USDT two hops forward or backward from the address.
     *
     * @param query - The address and quota key.
     * @param trace - `forward` follows funds out, `backward` follows them in.
     * @returns The addresses reached, or why the trace failed.
     */
    flow(query: ICounterpartyChainQuery, trace: 'forward' | 'backward'): Promise<CounterpartyChainRead<ICounterpartyFlowRead>>;

    /**
     * Find, among the given contacts' counterparties, addresses that share the
     * checked address's first and last four characters.
     *
     * @param query - The address and quota key.
     * @param contacts - The contacts to search, usually the busiest few.
     * @returns One match per contact that traded with a lookalike, or why the read failed.
     */
    lookalikes(query: ICounterpartyChainQuery, contacts: readonly string[]): Promise<CounterpartyChainRead<ICounterpartyLookalikeMatch[]>>;

    /**
     * Read the address's permission updates over the stored chain data.
     *
     * @param query - The address and quota key.
     * @returns The count and newest update, or why they could not be read.
     */
    permissionChanges(query: ICounterpartyChainQuery): Promise<CounterpartyChainRead<ICounterpartyPermissionChangesDetail>>;
}
