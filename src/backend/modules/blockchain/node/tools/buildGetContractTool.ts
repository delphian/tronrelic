/**
 * @fileoverview The `blockchain-node-get-contract` AI tool: a deployed contract's settings, ABI, and code.
 *
 * Returns what the node stores about a contract: who deployed it, how its
 * energy cost is split between caller and deployer, its dynamic energy state,
 * its ABI, and its code. The ABI is rendered as one Solidity-style line per
 * entry, which carries every fact of the entry in a fraction of the space of
 * its JSON, so a large contract's ABI fits the result whole.
 */
import type { IAiTool, IBlockchainNodeService, IContractAbiEntry } from '@/types';
import {
    describeNodeFailure,
    limitForModel,
    NODE_TOOL_CAPABILITY,
    NODE_TOOL_NAMES,
    NODE_TOOL_NOTE
} from './nodeToolShared.js';

/** Most ABI lines returned; a contract's ABI rarely has more than a few hundred entries. */
const ABI_LIMIT = 300;

/**
 * Build the contract tool.
 *
 * @param nodeService - Live node reads.
 * @returns The tool definition ready for `registerTool`.
 */
export function buildGetContractTool(nodeService: IBlockchainNodeService): IAiTool {
    return {
        name: NODE_TOOL_NAMES.getContract,
        title: 'Get a contract from the node',
        description:
            'Read a deployed TRON smart contract from the blockchain node: its settings, ABI, and code. Use when ' +
            'the user asks what a contract is, what methods or events it declares, who deployed it, or who pays ' +
            'for calls to it. The address parameter (required) is the contract\'s base58 address. Returns ' +
            'contract with address, name (set by the deployer), originAddress (the deployer), ' +
            'consumeUserResourcePercent (the percent of each call\'s energy the caller pays; the deployer pays ' +
            'the rest up to originEnergyLimit per call), originEnergyLimit, codeHash, deployTxId when known, ' +
            'state (energyUsage this cycle, energyFactor, the extra energy each call costs in ten-thousandths, ' +
            'so 34000 adds 340%, and updateCycle), abiEntryCount, abi as one line per entry such as "function ' +
            `transfer(address _to, uint256 _value) nonpayable returns (bool)" (at most ${ABI_LIMIT}), and ` +
            'bytecode and runtimeCode, cut with their full length shown. An empty abi means the deployer ' +
            'cleared it. Returns contract: null when no contract is deployed at the address, which includes ' +
            `every ordinary wallet. To run a read-only method, use ${NODE_TOOL_NAMES.callContract}. ${NODE_TOOL_NOTE}`,
        capability: NODE_TOOL_CAPABILITY,
        inputSchema: {
            type: 'object',
            description: 'The contract to read.',
            properties: {
                address: { type: 'string', description: 'Base58 address of the contract (T…, 34 characters).' }
            },
            required: ['address'],
            additionalProperties: false
        },
        handler: async (input: Record<string, unknown>) => {
            const address = typeof input.address === 'string' ? input.address.trim() : '';
            let result: Record<string, unknown>;
            try {
                const contract = await nodeService.getContract(address);
                result = {
                    success: true,
                    contract: contract
                        ? {
                            ...(limitForModel({ ...contract, abi: undefined }) as Record<string, unknown>),
                            abiEntryCount: contract.abi.length,
                            abi: [
                                ...contract.abi.slice(0, ABI_LIMIT).map(entry => limitForModel(describeAbiEntry(entry))),
                                ...(contract.abi.length > ABI_LIMIT ? [`… ${contract.abi.length - ABI_LIMIT} more entries not shown`] : [])
                            ]
                        }
                        : null
                };
            } catch (error) {
                result = describeNodeFailure(error, NODE_TOOL_NAMES.getContract, { address });
            }
            return result;
        }
    };
}

/**
 * Write one ABI entry as a Solidity-style declaration line, keeping its kind,
 * name, parameter types and names, indexed flags, mutability, and outputs.
 *
 * @param entry - The entry.
 * @returns The line, such as `event Transfer(address indexed from, address indexed to, uint256 value)`.
 */
export function describeAbiEntry(entry: IContractAbiEntry): string {
    const inputs = entry.inputs
        .map(input => [input.type, input.indexed ? 'indexed' : '', input.name].filter(Boolean).join(' '))
        .join(', ');
    const outputs = entry.outputs.map(output => [output.type, output.name].filter(Boolean).join(' ')).join(', ');
    const mutability = entry.stateMutability?.toLowerCase() ?? (entry.payable ? 'payable' : entry.constant ? 'view' : '');
    const kind = entry.type.toLowerCase();
    const parts = [
        `${kind}${entry.name ? ` ${entry.name}` : ''}(${inputs})`,
        kind === 'event' ? '' : mutability,
        entry.anonymous ? 'anonymous' : '',
        outputs ? `returns (${outputs})` : ''
    ];
    return parts.filter(Boolean).join(' ');
}
