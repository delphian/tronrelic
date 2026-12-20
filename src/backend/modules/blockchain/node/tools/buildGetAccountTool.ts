/**
 * @fileoverview The `blockchain-node-get-account` AI tool: any account as the node holds it now.
 *
 * Returns everything java-tron stores about one account at the moment of the
 * call: balance, Stake 2.0 and Stake 1.0 stake, pending unstakes, delegation
 * totals, votes, permissions with their allowed operations, TRC-10 balances,
 * resource limits and use, and the network totals the limits come from. It is
 * the only way to see an account's state now, since stored chain data records
 * changes rather than state.
 */
import type { IAiTool, IBlockchainNodeService } from '@/types';
import { AI_TOOL_NAMES } from '../../chain-query/tools/chainQueryToolShared.js';
import {
    describeNodeFailure,
    limitForModel,
    NODE_LIST_LIMIT,
    NODE_TOOL_CAPABILITY,
    NODE_TOOL_NAMES,
    NODE_TOOL_NOTE
} from './nodeToolShared.js';

/**
 * Build the account tool.
 *
 * @param nodeService - Live node reads.
 * @returns The tool definition ready for `registerTool`.
 */
export function buildGetAccountTool(nodeService: IBlockchainNodeService): IAiTool {
    return {
        name: NODE_TOOL_NAMES.getAccount,
        title: 'Get an account from the node',
        description:
            'Read one TRON account as the blockchain node holds it right now. Use when the user asks for an ' +
            'account\'s current balance, stake, resources, votes, or permissions, or who can sign for it. The ' +
            'address parameter (required) is the base58 address. Returns account with: type, name and accountId ' +
            '(set by the holder), balanceSun, activation and last-activity times, allowanceSun (unwithdrawn ' +
            'Super Representative rewards), isWitness, votes; stake, the Stake 2.0 TRX staked for energy, ' +
            'bandwidth, and TRON Power, pending unstakes with the time each can be withdrawn, and TRX delegated ' +
            'out and received in for each resource; legacyStake, the same for Stake 1.0; permissions, the owner, ' +
            'witness, and active permissions, each with threshold, keys and weights, and for an active permission ' +
            'the contract types it may sign (operations), so you can tell when another key controls the account; ' +
            `trc10Balances (at most ${NODE_LIST_LIMIT} listed); and resources, the energy and bandwidth limits and ` +
            'use, TRON Power, storage, per-token bandwidth, and the network totals the limits are computed from. ' +
            'Returns account: null when the address has never been activated. Use ' +
            `${NODE_TOOL_NAMES.getDelegations} for who the stake is delegated to or from, and ` +
            `${NODE_TOOL_NAMES.listAccountTransactions} for history. For a profile of recent activity with ` +
            `address tags, use ${AI_TOOL_NAMES.addressProfile}. ${NODE_TOOL_NOTE}`,
        capability: NODE_TOOL_CAPABILITY,
        inputSchema: {
            type: 'object',
            description: 'The account to read.',
            properties: {
                address: { type: 'string', description: 'Base58 TRON address (T…, 34 characters).' }
            },
            required: ['address'],
            additionalProperties: false
        },
        handler: async (input: Record<string, unknown>) => {
            const address = typeof input.address === 'string' ? input.address.trim() : '';
            let result: Record<string, unknown>;
            try {
                const account = await nodeService.getAccount(address);
                result = { success: true, account: account ? limitForModel(account) : null };
            } catch (error) {
                result = describeNodeFailure(error, NODE_TOOL_NAMES.getAccount, { address });
            }
            return result;
        }
    };
}
