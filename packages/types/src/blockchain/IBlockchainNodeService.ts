import type { INodeAccount } from './INodeAccount.js';
import type { INodeAccountHistoryQuery } from './INodeAccountHistoryQuery.js';
import type { INodeAccountTransaction } from './INodeAccountTransaction.js';
import type { INodeBlock } from './INodeBlock.js';
import type { INodeContract } from './INodeContract.js';
import type { INodeContractCallRequest } from './INodeContractCallRequest.js';
import type { INodeContractCallResult } from './INodeContractCallResult.js';
import type { INodeContractEvent } from './INodeContractEvent.js';
import type { INodeContractEventQuery } from './INodeContractEventQuery.js';
import type { INodeDelegationPage } from './INodeDelegationPage.js';
import type { INodeInternalTransaction } from './INodeInternalTransaction.js';
import type { INodePage } from './INodePage.js';
import type { INodeTokenTransfer } from './INodeTokenTransfer.js';

/**
 * Live reads from a TRON node and its history index.
 *
 * The platform's own chain data covers a short window, so anything older, and
 * any account's state now, has to come from a node. This service is the one
 * place that reads it, and it returns the node's answers decoded into types
 * that do not depend on the provider: base58 addresses, exact integers, and
 * decoded text. Every call is a request to an outside service, so it can fail;
 * a failure rejects rather than returning an empty answer, so a caller never
 * reads an outage as "nothing there". Input that is not valid rejects with an
 * error whose `name` is `NodeQueryInputError` and whose message names the
 * field and how to correct it.
 *
 * Published on the service registry as `'blockchain-node'`. Single
 * transactions are read through `ITransactionDetailService`, which caches them.
 */
export interface IBlockchainNodeService {
    /**
     * Read an account as it is now.
     *
     * @param address - Base58 address.
     * @returns The account, or null when the node has no account at that
     *   address because it has never been activated.
     */
    getAccount(address: string): Promise<INodeAccount | null>;

    /**
     * Read an account's current Stake 2.0 delegations in both directions, a
     * page of counterparties at a time.
     *
     * @param address - Base58 address.
     * @param page - Counterparties per page (1 to 50, default 20) and the cursor from the previous page.
     * @returns The page, with the total counterparty counts.
     */
    getDelegations(address: string, page?: { limit?: number; cursor?: string }): Promise<INodeDelegationPage>;

    /**
     * List an account's transactions from the history index.
     *
     * @param query - The account and the filters.
     * @returns One page of transactions.
     */
    listAccountTransactions(query: INodeAccountHistoryQuery): Promise<INodePage<INodeAccountTransaction>>;

    /**
     * List an account's TRC-20 transfers and approvals from the history index.
     *
     * @param query - The account and the filters, optionally one token contract.
     * @returns One page of transfers.
     */
    listAccountTokenTransfers(query: INodeAccountHistoryQuery): Promise<INodePage<INodeTokenTransfer>>;

    /**
     * List the internal transactions that touched an account, from the history index.
     *
     * @param query - The account and the filters.
     * @returns One page of internal transactions.
     */
    listAccountInternalTransactions(query: INodeAccountHistoryQuery): Promise<INodePage<INodeInternalTransaction>>;

    /**
     * Read a block and a slice of its transactions.
     *
     * @param query - The block number, or none for the latest block, and which slice of transactions to decode.
     * @returns The block, or null when the node has no block at that height yet.
     */
    getBlock(query: { number?: number; offset?: number; limit?: number }): Promise<INodeBlock | null>;

    /**
     * List a contract's events from the event index, decoded by the contract's ABI.
     *
     * @param query - The contract and the filters.
     * @returns One page of events.
     */
    listContractEvents(query: INodeContractEventQuery): Promise<INodePage<INodeContractEvent>>;

    /**
     * Read a deployed contract's settings, ABI, code, and energy state.
     *
     * @param address - Base58 address of the contract.
     * @returns The contract, or null when no contract is deployed at that address.
     */
    getContract(address: string): Promise<INodeContract | null>;

    /**
     * Run a read-only contract call and return its answer. Nothing is signed
     * or stored, and state the call writes is discarded.
     *
     * @param request - The contract, method, and arguments.
     * @returns The node's answer.
     */
    callContract(request: INodeContractCallRequest): Promise<INodeContractCallResult>;
}
