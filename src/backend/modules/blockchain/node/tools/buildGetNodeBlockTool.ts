/**
 * @fileoverview The `blockchain-node-get-block` AI tool: any block, of any age, from the node.
 *
 * Returns a block's header and a slice of its signed transactions. The stored
 * chain data covers recent blocks only, so this is how an older block is read.
 * A block can hold more than a thousand transactions, so they are returned a
 * slice at a time with the offset of the next slice.
 */
import type { IAiTool, IBlockchainNodeService } from '@/types';
import { AI_TOOL_NAMES } from '../../chain-query/tools/chainQueryToolShared.js';
import {
    describeNodeFailure,
    fitToBudget,
    limitForModel,
    NODE_ROW_BUDGET,
    NODE_TOOL_CAPABILITY,
    NODE_TOOL_NAMES,
    NODE_TOOL_NOTE,
    readToolLimit
} from './nodeToolShared.js';

/** Largest slice this tool returns; each transaction can run to a few kilobytes. */
const MAX_SLICE = 50;

/** Slice size when the model asks for none. */
const DEFAULT_SLICE = 20;

/**
 * Build the block tool.
 *
 * @param nodeService - Live node reads.
 * @returns The tool definition ready for `registerTool`.
 */
export function buildGetNodeBlockTool(nodeService: IBlockchainNodeService): IAiTool {
    return {
        name: NODE_TOOL_NAMES.getBlock,
        title: 'Get a block from the node',
        description:
            'Read one TRON block of any age, or the latest one, from the blockchain node: its header and a slice ' +
            'of its transactions. Use for a block older than the stored chain data, or to see the chain\'s ' +
            'current head. Parameters: number, the block height (omit for the latest block); offset, the ' +
            `position of the first transaction to return, default 0; limit, 1 to ${MAX_SLICE}, default ` +
            `${DEFAULT_SLICE}. Returns block with number, id, parentHash, timestamp, witnessAddress (the Super ` +
            'Representative that produced it), witnessSignature, txTrieRoot, version, transactionCount, ' +
            'transactionOffset, and transactions, each with txId, type, status, from, to, amountSun, memo, ' +
            'contract, parameters, signatures and signers, permissionId, feeLimitSun, expiration, and the ' +
            'reference block; plus nextOffset, the offset of the next slice, or null when this slice reaches the ' +
            'end. A transaction whose fields would not fit is shortened from its deepest levels, and if it still ' +
            'does not fit its largest fields are left out and named in omittedFields. A block carries no ' +
            'receipts, so transactions have no fee, energy, or events: use ' +
            `${NODE_TOOL_NAMES.getTransaction} on a txId for those. Returns block: null when the height is beyond ` +
            `the chain's head. For a recent block with tags, token decimals, and USD prices, use ` +
            `${AI_TOOL_NAMES.getBlock}. ${NODE_TOOL_NOTE}`,
        capability: NODE_TOOL_CAPABILITY,
        inputSchema: {
            type: 'object',
            description: 'The block and which of its transactions to return.',
            properties: {
                number: { type: 'integer', minimum: 0, description: 'Block height. Omit for the latest block.' },
                offset: { type: 'integer', minimum: 0, description: 'Position of the first transaction to return. Defaults to 0.' },
                limit: { type: 'integer', minimum: 1, maximum: MAX_SLICE, description: `Transactions to return, 1 to ${MAX_SLICE}. Defaults to ${DEFAULT_SLICE}.` }
            },
            additionalProperties: false
        },
        inputExamples: [
            {},
            { number: 60000000 },
            { number: 60000000, offset: 20, limit: 50 }
        ],
        handler: async (input: Record<string, unknown>) => {
            let result: Record<string, unknown>;
            try {
                const block = await nodeService.getBlock({
                    number: input.number as number | undefined,
                    offset: input.offset as number | undefined,
                    limit: readToolLimit(input.limit, MAX_SLICE, DEFAULT_SLICE)
                });
                let nextOffset: number | null = null;
                if (block) {
                    const end = block.transactionOffset + block.transactions.length;
                    nextOffset = end < block.transactionCount && block.transactions.length > 0 ? end : null;
                }
                result = {
                    success: true,
                    block: block
                        ? {
                            ...(limitForModel({ ...block, transactions: undefined }) as Record<string, unknown>),
                            transactions: block.transactions.map(transaction => fitToBudget(transaction, NODE_ROW_BUDGET))
                        }
                        : null,
                    nextOffset
                };
            } catch (error) {
                result = describeNodeFailure(error, NODE_TOOL_NAMES.getBlock, { number: input.number });
            }
            return result;
        }
    };
}
