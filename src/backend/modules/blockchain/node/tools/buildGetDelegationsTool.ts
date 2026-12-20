/**
 * @fileoverview The `blockchain-node-get-delegations` AI tool: an account's current Stake 2.0 delegations.
 *
 * The node lists an account's delegation counterparties in one reply and then
 * answers each pair separately, so this tool reads a page of counterparties
 * per call and reports the totals, letting the model page through an account
 * that lends to thousands of others without one call costing thousands of
 * requests.
 */
import type { IAiTool, IBlockchainNodeService } from '@/types';
import { AI_TOOL_NAMES } from '../../chain-query/tools/chainQueryToolShared.js';
import { NODE_LIMITS } from '../BlockchainNodeService.js';
import {
    describeNodeFailure,
    limitForModel,
    NODE_TOOL_CAPABILITY,
    NODE_TOOL_NAMES,
    NODE_TOOL_NOTE,
    readToolLimit
} from './nodeToolShared.js';

/**
 * Build the delegations tool.
 *
 * @param nodeService - Live node reads.
 * @returns The tool definition ready for `registerTool`.
 */
export function buildGetDelegationsTool(nodeService: IBlockchainNodeService): IAiTool {
    const { default: fallback, max } = NODE_LIMITS.delegations;

    return {
        name: NODE_TOOL_NAMES.getDelegations,
        title: 'Get an account\'s delegations from the node',
        description:
            'Read an account\'s current Stake 2.0 resource delegations in both directions, as the blockchain ' +
            'node holds them right now: the accounts it lends energy or bandwidth to, and the accounts that lend ' +
            'to it. Use when the user asks who an account delegates to, who delegates to it, or whether a ' +
            'delegation is still in place. Parameters: address (required), base58; limit, counterparties per ' +
            `page, 1 to ${max}, default ${fallback}; cursor, the nextCursor of the previous page. Returns ` +
            'delegatedToCount and receivedFromCount, the totals across all pages; delegations, each with from, ' +
            'to, energySun and bandwidthSun (the staked TRX lent, not the energy it yields), and ' +
            'energyLockedUntil and bandwidthLockedUntil when the delegation was locked (a time in the past means ' +
            'the lock has run out); and nextCursor, null on the last page. Delegations the account makes come ' +
            'first, then those it receives. One pair can appear twice, once locked and once not. Each ' +
            'counterparty costs one node request, which is why pages are small. For a history of delegation ' +
            `changes in the last weeks, with amounts in energy, use ${AI_TOOL_NAMES.resourceDelegations}. ` +
            NODE_TOOL_NOTE,
        capability: NODE_TOOL_CAPABILITY,
        inputSchema: {
            type: 'object',
            description: 'The account and the page.',
            properties: {
                address: { type: 'string', description: 'Base58 TRON address (T…, 34 characters).' },
                limit: { type: 'integer', minimum: 1, maximum: max, description: `Counterparties per page, 1 to ${max}. Defaults to ${fallback}.` },
                cursor: { type: 'string', description: 'The nextCursor from the previous page for the same address.' }
            },
            required: ['address'],
            additionalProperties: false
        },
        inputExamples: [
            { address: 'TXFBqBbqJommqZf7BV8NNYzePh97UmJodJ' },
            { address: 'TXFBqBbqJommqZf7BV8NNYzePh97UmJodJ', limit: 25, cursor: '10' }
        ],
        handler: async (input: Record<string, unknown>) => {
            const address = typeof input.address === 'string' ? input.address.trim() : '';
            let result: Record<string, unknown>;
            try {
                const page = await nodeService.getDelegations(address, {
                    limit: readToolLimit(input.limit, max, fallback),
                    cursor: input.cursor as string | undefined
                });
                result = {
                    success: true,
                    address: page.address,
                    delegatedToCount: page.delegatedToCount,
                    receivedFromCount: page.receivedFromCount,
                    delegations: limitForModel(page.items),
                    nextCursor: page.nextCursor
                };
            } catch (error) {
                result = describeNodeFailure(error, NODE_TOOL_NAMES.getDelegations, { address });
            }
            return result;
        }
    };
}
