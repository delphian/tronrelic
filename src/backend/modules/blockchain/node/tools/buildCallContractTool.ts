/**
 * @fileoverview The `blockchain-node-call-contract` AI tool: run a read-only contract method on the node.
 *
 * The node executes the call against the chain's current state and returns
 * the answer without signing or storing anything, so a method that writes
 * state still runs and its changes are discarded. That makes it the way to
 * read any contract's current state, such as a token balance or a pool's
 * reserves, and to see whether a call would revert and what it would cost.
 */
import type { IAiTool, IBlockchainNodeService, INodeContractCallRequest } from '@/types';
import { describeEventLog } from '../../chain-query/describeEventLog.js';
import {
    describeNodeFailure,
    limitedList,
    limitForModel,
    NODE_LIST_LIMIT,
    NODE_TOOL_CAPABILITY,
    NODE_TOOL_NAMES,
    NODE_TOOL_NOTE
} from './nodeToolShared.js';

/**
 * Build the contract call tool.
 *
 * @param nodeService - Live node reads.
 * @returns The tool definition ready for `registerTool`.
 */
export function buildCallContractTool(nodeService: IBlockchainNodeService): IAiTool {
    return {
        name: NODE_TOOL_NAMES.callContract,
        title: 'Call a contract method on the node (read-only)',
        description:
            'Run one TRON smart contract method on the blockchain node as a read-only call and return its answer. ' +
            'The node runs it against the current state and signs, stores, and broadcasts nothing; a method that ' +
            'writes state still runs, and its changes are discarded. Use to read a contract\'s current state, ' +
            'such as balanceOf(address) on a token, or to check whether a call would revert and how much energy ' +
            'it would use. Parameters: contractAddress (required); functionSignature (required), the method with ' +
            'its parameter types and no names, such as "balanceOf(address)"; arguments, the values as a list of ' +
            '{ type, value } in order, whose types must match the signature, with addresses in base58, integers ' +
            'as decimal strings, and arrays as lists; or parameterHex instead, the arguments already ABI-encoded; ' +
            'outputTypes, the method\'s return types such as ["uint256"], to decode the answer; callerAddress, ' +
            'the account to run as, for a method that reads its caller (defaults to the zero address); ' +
            'callValueSun, TRX to send to a payable method. Returns call with success (false when it reverted ' +
            'or failed), message (the node\'s reason and the contract\'s revert reason, when given), returnData ' +
            '(hex), decoded (one text value per output type, addresses base58, integers as decimal strings in ' +
            'base units, lists as JSON; null when no outputTypes were given or the data does not decode), ' +
            'energyUsed, energyPenalty (the part of energyUsed added because the contract is heavily used), and ' +
            `events, the event logs the call would have emitted, up to ${NODE_LIST_LIMIT} of them, with total, ` +
            'returned, and truncated beside the logs. Find a method\'s signature and output types with ' +
            `${NODE_TOOL_NAMES.getContract}. ${NODE_TOOL_NOTE}`,
        capability: NODE_TOOL_CAPABILITY,
        inputSchema: {
            type: 'object',
            description: 'The contract, the method, and its arguments.',
            properties: {
                contractAddress: { type: 'string', description: 'Base58 address of the contract.' },
                functionSignature: { type: 'string', description: 'The method with parameter types and no names, such as "balanceOf(address)".' },
                arguments: {
                    type: 'array',
                    maxItems: 16,
                    description: 'The arguments in order. Give this or parameterHex, not both.',
                    items: {
                        type: 'object',
                        properties: {
                            type: { type: 'string', description: 'The argument\'s ABI type, such as "address" or "uint256".' },
                            value: { description: 'The value: base58 for an address, a decimal string for an integer, a list for an array.' }
                        },
                        required: ['type', 'value'],
                        additionalProperties: false
                    }
                },
                parameterHex: { type: 'string', description: 'The arguments already ABI-encoded, hex. Give this or arguments, not both.' },
                outputTypes: {
                    type: 'array',
                    maxItems: 16,
                    items: { type: 'string' },
                    description: 'The method\'s return types, such as ["uint256"], to decode the answer.'
                },
                callerAddress: { type: 'string', description: 'Base58 account to run the call as. Defaults to the zero address.' },
                callValueSun: { type: 'integer', minimum: 0, description: 'TRX to send with the call, in sun, for a payable method.' }
            },
            required: ['contractAddress', 'functionSignature'],
            additionalProperties: false
        },
        inputExamples: [
            {
                contractAddress: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
                functionSignature: 'balanceOf(address)',
                arguments: [{ type: 'address', value: 'TXFBqBbqJommqZf7BV8NNYzePh97UmJodJ' }],
                outputTypes: ['uint256']
            },
            { contractAddress: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', functionSignature: 'totalSupply()', outputTypes: ['uint256'] },
            {
                contractAddress: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
                functionSignature: 'transfer(address,uint256)',
                arguments: [
                    { type: 'address', value: 'TAUN6FwrnwwmaEqYcckffC7wYmbaS6cBiX' },
                    { type: 'uint256', value: '1000000' }
                ],
                callerAddress: 'TXFBqBbqJommqZf7BV8NNYzePh97UmJodJ',
                outputTypes: ['bool']
            }
        ],
        handler: async (input: Record<string, unknown>) => {
            const contractAddress = typeof input.contractAddress === 'string' ? input.contractAddress.trim() : '';
            let result: Record<string, unknown>;
            try {
                const call = await nodeService.callContract({
                    contractAddress,
                    functionSignature: input.functionSignature as string,
                    arguments: input.arguments as INodeContractCallRequest['arguments'],
                    parameterHex: input.parameterHex as string | undefined,
                    outputTypes: input.outputTypes as string[] | undefined,
                    callerAddress: input.callerAddress as string | undefined,
                    callValueSun: input.callValueSun as number | undefined
                });
                result = {
                    success: true,
                    call: {
                        ...(limitForModel({ ...call, events: undefined }) as Record<string, unknown>),
                        events: limitedList(
                            call.events,
                            NODE_LIST_LIMIT,
                            'logs',
                            event => describeEventLog(event.logIndex, event.contractAddress, event.topics, event.data)
                        )
                    }
                };
            } catch (error) {
                result = describeNodeFailure(error, NODE_TOOL_NAMES.callContract, {
                    contractAddress,
                    functionSignature: typeof input.functionSignature === 'string' ? input.functionSignature.slice(0, 100) : undefined
                });
            }
            return result;
        }
    };
}
