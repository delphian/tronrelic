/**
 * @fileoverview The `blockchain-node-list-account-internal-transactions` AI tool: calls contracts made to or from an account.
 *
 * An internal transaction is a call a contract made while a transaction ran,
 * such as a payout contract sending TRX. Those payments never appear as the
 * account's own transactions, so an account paid by a contract has a history
 * only here. Read a page at a time from TronGrid's account history index.
 */
import type { IAiTool, IBlockchainNodeService } from '@/types';
import { AI_TOOL_NAMES } from '../../chain-query/tools/chainQueryToolShared.js';
import {
    accountHistorySchema,
    describeNodeFailure,
    limitForModel,
    NODE_LIST_LIMIT,
    NODE_TOOL_CAPABILITY,
    NODE_TOOL_NAMES,
    NODE_TOOL_NOTE,
    pagingSchema,
    readToolHistoryQuery
} from './nodeToolShared.js';

/** Page size when the model asks for none. */
const DEFAULT_PAGE = 50;

/**
 * Build the account internal transactions tool.
 *
 * @param nodeService - Live node reads.
 * @returns The tool definition ready for `registerTool`.
 */
export function buildListAccountInternalTransactionsTool(nodeService: IBlockchainNodeService): IAiTool {
    return {
        name: NODE_TOOL_NAMES.listAccountInternalTransactions,
        title: 'List an account\'s internal transactions from the node',
        description:
            'List the internal transactions that touched a TRON account, of any age, newest first by default, ' +
            'from the blockchain node\'s account history index. An internal transaction is a call a contract made ' +
            'while a transaction ran, such as a contract paying out TRX; such payments never appear among the ' +
            'account\'s own transactions. Use when the user asks whether a contract paid an account, or how a ' +
            'contract moved TRX or TRC-10 tokens. Parameters: address (required); direction, from or to; since ' +
            `and until, ISO 8601 times; order; limit, 1 to ${NODE_LIST_LIMIT}, default ${DEFAULT_PAGE}; cursor; ` +
            'onlyConfirmed. Returns internalTransactions, each with txId (the transaction it ran in), hash, ' +
            'timestamp, from, to, note (the kind of call, such as call), rejected (true when nothing it carried ' +
            'moved), values (each an amount in base units, with tokenId for a TRC-10 token and none for TRX, ' +
            'where TRX amounts are in sun), and unconfirmed; plus nextCursor. TRC-20 token movements are events, ' +
            `not internal transactions: use ${NODE_TOOL_NAMES.listAccountTokenTransfers} for those. For payouts ` +
            `in the last weeks with tags and USD prices, use ${AI_TOOL_NAMES.contractPayouts}. ${NODE_TOOL_NOTE}`,
        capability: NODE_TOOL_CAPABILITY,
        inputSchema: {
            type: 'object',
            description: 'The account, the filters, and the page.',
            properties: {
                ...accountHistorySchema('internal transactions'),
                ...pagingSchema(NODE_LIST_LIMIT, DEFAULT_PAGE)
            },
            required: ['address'],
            additionalProperties: false
        },
        inputExamples: [
            { address: 'TXFBqBbqJommqZf7BV8NNYzePh97UmJodJ' },
            { address: 'TXFBqBbqJommqZf7BV8NNYzePh97UmJodJ', direction: 'to', since: '2025-06-01T00:00:00Z', limit: 100 }
        ],
        handler: async (input: Record<string, unknown>) => {
            let result: Record<string, unknown>;
            try {
                const page = await nodeService.listAccountInternalTransactions(readToolHistoryQuery(input, NODE_LIST_LIMIT, DEFAULT_PAGE));
                result = {
                    success: true,
                    returned: page.items.length,
                    internalTransactions: limitForModel(page.items),
                    nextCursor: page.nextCursor
                };
            } catch (error) {
                result = describeNodeFailure(error, NODE_TOOL_NAMES.listAccountInternalTransactions, { address: input.address });
            }
            return result;
        }
    };
}
