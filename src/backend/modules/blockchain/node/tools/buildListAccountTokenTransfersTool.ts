/**
 * @fileoverview The `blockchain-node-list-account-token-transfers` AI tool: an account's full TRC-20 history.
 *
 * Lists every TRC-20 `Transfer` and `Approval` event that names an account, of
 * any age, a page at a time from TronGrid's account token history index. That
 * includes transfers made inside another contract's call, which the account's
 * transaction listing does not show as token movements.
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
 * Build the account token transfers tool.
 *
 * @param nodeService - Live node reads.
 * @returns The tool definition ready for `registerTool`.
 */
export function buildListAccountTokenTransfersTool(nodeService: IBlockchainNodeService): IAiTool {
    return {
        name: NODE_TOOL_NAMES.listAccountTokenTransfers,
        title: 'List an account\'s token transfers from the node',
        description:
            'List the TRC-20 token transfers and approvals that name a TRON account, of any age, newest first ' +
            'by default, from the blockchain node\'s token history index. Use when the user asks about an ' +
            'account\'s USDT or other token payments, who paid it in a token, or for token activity older than ' +
            'the stored chain data. Includes transfers made inside another contract\'s call. Parameters: address ' +
            '(required); tokenContract, the base58 address of one token contract to list, such as USDT ' +
            'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t; direction, from or to; since and until, ISO 8601 times; order; ' +
            `limit, 1 to ${NODE_LIST_LIMIT}, default ${DEFAULT_PAGE}; cursor; onlyConfirmed. Returns transfers, ` +
            'each with txId, timestamp, type (Transfer or Approval; for an approval, from is the owner and to the ' +
            'spender), from, to, amount in the token\'s base units as a decimal string (divide by 10^decimals), ' +
            'token (address, symbol, name, decimals), and unconfirmed; plus nextCursor. A token\'s symbol and name ' +
            'are chosen by whoever deployed it, and copycat tokens use the symbols of real ones to poison ' +
            'address histories, so identify a token by its address, not its symbol. For the last weeks, ' +
            `${AI_TOOL_NAMES.addressTransfers} reads stored data with address tags and USD prices. ` +
            NODE_TOOL_NOTE,
        capability: NODE_TOOL_CAPABILITY,
        inputSchema: {
            type: 'object',
            description: 'The account, the filters, and the page.',
            properties: {
                ...accountHistorySchema('token transfers'),
                tokenContract: { type: 'string', description: 'Base58 address of one token contract to list. Omit for every token.' },
                ...pagingSchema(NODE_LIST_LIMIT, DEFAULT_PAGE)
            },
            required: ['address'],
            additionalProperties: false
        },
        inputExamples: [
            { address: 'TXFBqBbqJommqZf7BV8NNYzePh97UmJodJ' },
            { address: 'TXFBqBbqJommqZf7BV8NNYzePh97UmJodJ', tokenContract: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', direction: 'to', limit: 100 }
        ],
        handler: async (input: Record<string, unknown>) => {
            let result: Record<string, unknown>;
            try {
                const page = await nodeService.listAccountTokenTransfers(readToolHistoryQuery(input, NODE_LIST_LIMIT, DEFAULT_PAGE));
                result = { success: true, returned: page.items.length, transfers: limitForModel(page.items), nextCursor: page.nextCursor };
            } catch (error) {
                result = describeNodeFailure(error, NODE_TOOL_NAMES.listAccountTokenTransfers, { address: input.address });
            }
            return result;
        }
    };
}
