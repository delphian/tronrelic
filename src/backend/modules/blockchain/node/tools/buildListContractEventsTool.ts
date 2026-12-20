/**
 * @fileoverview The `blockchain-node-list-contract-events` AI tool: every event a contract emitted, decoded.
 *
 * Lists a contract's events of any age, a page at a time, from TronGrid's
 * contract event index, which decodes each log by the contract's own ABI. So
 * every event a contract declares arrives with named arguments, not only the
 * well-known ones such as TRC-20 `Transfer`.
 */
import type { IAiTool, IBlockchainNodeService } from '@/types';
import { AI_TOOL_NAMES } from '../../chain-query/tools/chainQueryToolShared.js';
import {
    describeNodeFailure,
    fitToBudget,
    NODE_LIST_LIMIT,
    NODE_ROW_BUDGET,
    NODE_TOOL_CAPABILITY,
    NODE_TOOL_NAMES,
    NODE_TOOL_NOTE,
    pagingSchema,
    readToolLimit,
    readToolTime
} from './nodeToolShared.js';

/** Page size when the model asks for none. */
const DEFAULT_PAGE = 50;

/**
 * Build the contract events tool.
 *
 * @param nodeService - Live node reads.
 * @returns The tool definition ready for `registerTool`.
 */
export function buildListContractEventsTool(nodeService: IBlockchainNodeService): IAiTool {
    return {
        name: NODE_TOOL_NAMES.listContractEvents,
        title: 'List a contract\'s events from the node',
        description:
            'List the events a TRON smart contract emitted, of any age, newest first by default, decoded by the ' +
            'contract\'s own ABI, from the blockchain node\'s event index. Use when the user asks what a contract ' +
            'did, such as its orders, payments, or configuration changes, or for events older than the stored ' +
            'chain data. Parameters: contractAddress (required), base58; eventName, such as Transfer, to list one ' +
            'kind; blockNumber, to list one block\'s events; since and until, ISO 8601 times; order; limit, 1 to ' +
            `${NODE_LIST_LIMIT}, default ${DEFAULT_PAGE}; cursor; onlyConfirmed. Returns events, each with txId, ` +
            'blockNumber, timestamp, eventIndex (position in the transaction\'s logs), contractAddress, ' +
            'callerContractAddress when the code ran through another contract, name, signature (the declaration ' +
            'with argument names), fields (each argument by name, addresses base58, numbers as decimal strings ' +
            'in base units), fieldTypes, and unconfirmed; plus nextCursor. To read the ABI itself, use ' +
            `${NODE_TOOL_NAMES.getContract}. For recent events with address tags, use ` +
            `${AI_TOOL_NAMES.contractEvents}. ${NODE_TOOL_NOTE}`,
        capability: NODE_TOOL_CAPABILITY,
        inputSchema: {
            type: 'object',
            description: 'The contract, the filters, and the page.',
            properties: {
                contractAddress: { type: 'string', description: 'Base58 address of the contract (T…, 34 characters).' },
                eventName: { type: 'string', description: 'Only events with this name, such as "Transfer". Case-sensitive.' },
                blockNumber: { type: 'integer', minimum: 0, description: 'Only events in this block.' },
                since: { type: 'string', description: 'Only events at or after this time, ISO 8601.' },
                until: { type: 'string', description: 'Only events at or before this time, ISO 8601.' },
                ...pagingSchema(NODE_LIST_LIMIT, DEFAULT_PAGE)
            },
            required: ['contractAddress'],
            additionalProperties: false
        },
        inputExamples: [
            { contractAddress: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', eventName: 'Transfer', limit: 20 },
            { contractAddress: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', since: '2025-06-01T00:00:00Z', until: '2025-06-02T00:00:00Z', order: 'asc' }
        ],
        handler: async (input: Record<string, unknown>) => {
            let result: Record<string, unknown>;
            try {
                const page = await nodeService.listContractEvents({
                    contractAddress: typeof input.contractAddress === 'string' ? input.contractAddress.trim() : '',
                    eventName: input.eventName as string | undefined,
                    blockNumber: input.blockNumber as number | undefined,
                    since: readToolTime(input.since, 'since'),
                    until: readToolTime(input.until, 'until'),
                    order: input.order as 'asc' | 'desc' | undefined,
                    limit: readToolLimit(input.limit, NODE_LIST_LIMIT, DEFAULT_PAGE),
                    cursor: input.cursor as string | undefined,
                    onlyConfirmed: input.onlyConfirmed as boolean | undefined
                });
                result = {
                    success: true,
                    returned: page.items.length,
                    events: page.items.map(event => fitToBudget(event, NODE_ROW_BUDGET)),
                    nextCursor: page.nextCursor
                };
            } catch (error) {
                result = describeNodeFailure(error, NODE_TOOL_NAMES.listContractEvents, { contractAddress: input.contractAddress });
            }
            return result;
        }
    };
}
