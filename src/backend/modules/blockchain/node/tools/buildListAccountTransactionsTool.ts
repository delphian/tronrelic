/**
 * @fileoverview The `blockchain-node-list-account-transactions` AI tool: an account's full transaction history.
 *
 * Lists the transactions an account sent or received, of any age, a page at a
 * time from TronGrid's account history index. Each row is the signed
 * transaction with its fees and resources, decoded the same way as a single
 * transaction lookup, so the model can read a history without one lookup per
 * transaction.
 */
import type { IAiTool, IBlockchainNodeService } from '@/types';
import { AI_TOOL_NAMES } from '../../chain-query/tools/chainQueryToolShared.js';
import {
    accountHistorySchema,
    describeNodeFailure,
    fitToBudget,
    NODE_ROW_BUDGET,
    NODE_TOOL_CAPABILITY,
    NODE_TOOL_NAMES,
    NODE_TOOL_NOTE,
    pagingSchema,
    readToolHistoryQuery
} from './nodeToolShared.js';

/** Largest page this tool returns; each row can run to a few kilobytes. */
const MAX_PAGE = 50;

/** Page size when the model asks for none. */
const DEFAULT_PAGE = 20;

/**
 * Build the account transactions tool.
 *
 * @param nodeService - Live node reads.
 * @returns The tool definition ready for `registerTool`.
 */
export function buildListAccountTransactionsTool(nodeService: IBlockchainNodeService): IAiTool {
    return {
        name: NODE_TOOL_NAMES.listAccountTransactions,
        title: 'List an account\'s transactions from the node',
        description:
            'List the transactions a TRON account sent or received, of any age, newest first by default, from ' +
            'the blockchain node\'s account history index. Use when the user asks what an account did, when it ' +
            'first or last did something, who paid it, or for activity older than the stored chain data. ' +
            'Parameters: address (required); direction, from or to; since and until, ISO 8601 times; order; ' +
            `limit, 1 to ${MAX_PAGE}, default ${DEFAULT_PAGE}; cursor, the nextCursor of the previous page, sent ` +
            'with the same other fields; onlyConfirmed. Returns transactions, each with txId, blockNumber, ' +
            'timestamp, type (such as TransferContract or TriggerSmartContract), status, from, to, amountSun, ' +
            'feeSun, energy, bandwidth, memo, contract (address and parameters for a contract call), ' +
            'parameters (every field of the contract, addresses base58), signatures and signers (the keys that ' +
            'signed, which can differ from the sender), feeLimitSun, expiration, the reference block, receipt ' +
            '(energy split and fees, and withdraw or unfreeze amounts), internalTransactions that touched the ' +
            'account, and unconfirmed; plus nextCursor, null on the last page. Rows do not say which permission ' +
            `signed and carry no event logs: use ${NODE_TOOL_NAMES.getTransaction} on a txId for those. A row ` +
            'whose fields would not fit is shortened from its deepest levels, and if it still does not fit its ' +
            'largest fields are left out and named in omittedFields. TRC-20 token transfers are ' +
            `listed by ${NODE_TOOL_NAMES.listAccountTokenTransfers}, not here. For the last weeks, ` +
            `${AI_TOOL_NAMES.addressTransfers} reads stored data with address tags and USD prices. ` +
            NODE_TOOL_NOTE,
        capability: NODE_TOOL_CAPABILITY,
        inputSchema: {
            type: 'object',
            description: 'The account, the filters, and the page.',
            properties: {
                ...accountHistorySchema('transactions'),
                ...pagingSchema(MAX_PAGE, DEFAULT_PAGE)
            },
            required: ['address'],
            additionalProperties: false
        },
        inputExamples: [
            { address: 'TXFBqBbqJommqZf7BV8NNYzePh97UmJodJ' },
            { address: 'TXFBqBbqJommqZf7BV8NNYzePh97UmJodJ', direction: 'to', order: 'asc', limit: 50 },
            { address: 'TXFBqBbqJommqZf7BV8NNYzePh97UmJodJ', since: '2025-01-01T00:00:00Z', until: '2025-02-01T00:00:00Z' }
        ],
        handler: async (input: Record<string, unknown>) => {
            let result: Record<string, unknown>;
            try {
                const page = await nodeService.listAccountTransactions(readToolHistoryQuery(input, MAX_PAGE, DEFAULT_PAGE));
                result = {
                    success: true,
                    returned: page.items.length,
                    transactions: page.items.map(row => fitToBudget(row, NODE_ROW_BUDGET)),
                    nextCursor: page.nextCursor
                };
            } catch (error) {
                result = describeNodeFailure(error, NODE_TOOL_NAMES.listAccountTransactions, { address: input.address });
            }
            return result;
        }
    };
}
