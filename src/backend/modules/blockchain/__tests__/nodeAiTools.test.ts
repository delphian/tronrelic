/**
 * Tests for the `blockchain-node-*` AI tools and their registration.
 *
 * The node service is faked, so these tests pin what the tools add on top of
 * it: every tool is registered under the node provider with the read-only
 * classification, every worked example satisfies its own schema, bad input
 * comes back as the service's correctable message while an outage comes back
 * as a message that hides internal detail and does not claim the data is
 * empty, a page is never cut short, and oversized rows and code are shortened
 * rather than flooding the model's context.
 */
import { describe, expect, it, vi } from 'vitest';
import type { IAiTool, IAiToolRegistry, IBlockchainNodeService, IServiceRegistry, ITransactionDetailService } from '@/types';
import { NodeQueryInputError } from '../node/NodeQueryInputError.js';
import { buildNodeAiTools, registerNodeAiTools } from '../node/registerNodeAiTools.js';
import { NODE_LIST_LIMIT, NODE_ROW_BUDGET, NODE_TOOL_NAMES, NODE_TOOL_PROVIDER_ID } from '../node/tools/nodeToolShared.js';

const HOLDER = 'TMoRxdQEKXKPThrskk7sMwsHzej3WgnRC8';

/** A node service whose methods each test sets. */
function fakeNodeService(): Record<keyof IBlockchainNodeService, ReturnType<typeof vi.fn>> {
    return {
        getAccount: vi.fn(),
        getDelegations: vi.fn(),
        listAccountTransactions: vi.fn(),
        listAccountTokenTransfers: vi.fn(),
        listAccountInternalTransactions: vi.fn(),
        getBlock: vi.fn(),
        listContractEvents: vi.fn(),
        getContract: vi.fn(),
        callContract: vi.fn()
    };
}

/** Build the tools against a fake service and return them by name. */
function toolsFor(nodeService: ReturnType<typeof fakeNodeService>): Map<string, IAiTool> {
    const tools = buildNodeAiTools(
        nodeService as unknown as IBlockchainNodeService,
        { getTransactionById: vi.fn() } as unknown as ITransactionDetailService
    );
    return new Map(tools.map(tool => [tool.name, tool]));
}

/** Run one tool's handler with the given input. */
async function run(tools: Map<string, IAiTool>, name: string, input: Record<string, unknown>): Promise<Record<string, any>> {
    const tool = tools.get(name) as IAiTool;
    return await tool.handler(input, undefined as never, undefined as never) as Record<string, any>;
}

describe('blockchain node AI tools', () => {
    it('builds one tool per name in the table, each read-only and marked as surfacing untrusted content', () => {
        const tools = toolsFor(fakeNodeService());

        expect([...tools.keys()].sort()).toEqual(Object.values(NODE_TOOL_NAMES).sort());
        for (const tool of tools.values()) {
            expect(tool.capability).toEqual({ sideEffect: 'read', reversible: true, sensitivity: 'internal', surfacesUntrustedContent: true });
        }
    });

    it('gives worked examples that name only declared fields and include every required one', () => {
        for (const tool of toolsFor(fakeNodeService()).values()) {
            for (const example of tool.inputExamples ?? []) {
                for (const key of Object.keys(example)) {
                    expect(tool.inputSchema.properties, `${tool.name} example field ${key}`).toHaveProperty(key);
                }
                for (const key of tool.inputSchema.required ?? []) {
                    expect(example, `${tool.name} example lacks ${key}`).toHaveProperty(key);
                }
            }
        }
    });

    it('registers every tool under the node provider once the ai-tools registry appears', () => {
        const registry = { registerTool: vi.fn(), unregisterTool: vi.fn() };
        const serviceRegistry = {
            watch: vi.fn((_name: string, handlers: { onAvailable: (service: IAiToolRegistry) => void }) => {
                handlers.onAvailable(registry as unknown as IAiToolRegistry);
                return () => undefined;
            })
        };

        registerNodeAiTools(
            serviceRegistry as unknown as IServiceRegistry,
            fakeNodeService() as unknown as IBlockchainNodeService,
            { getTransactionById: vi.fn() } as unknown as ITransactionDetailService
        );

        expect(serviceRegistry.watch).toHaveBeenCalledWith('ai-tools', expect.any(Object));
        expect(registry.registerTool).toHaveBeenCalledTimes(Object.keys(NODE_TOOL_NAMES).length);
        for (const call of registry.registerTool.mock.calls) {
            expect(call[1]).toBe(NODE_TOOL_PROVIDER_ID);
        }
    });

    it('returns the service\'s message for bad input so the model can correct it', async () => {
        const nodeService = fakeNodeService();
        nodeService.getAccount.mockRejectedValue(new NodeQueryInputError('address must be a TRON address.'));

        const result = await run(toolsFor(nodeService), NODE_TOOL_NAMES.getAccount, { address: 'nope' });

        expect(result).toEqual({ success: false, error: 'address must be a TRON address.' });
    });

    it('hides an outage\'s detail and says the data is not known to be empty', async () => {
        const nodeService = fakeNodeService();
        nodeService.getAccount.mockRejectedValue(new Error('connect ECONNREFUSED internal-host:8090'));

        const result = await run(toolsFor(nodeService), NODE_TOOL_NAMES.getAccount, { address: HOLDER });

        expect(result.success).toBe(false);
        expect(result.error).not.toContain('internal-host');
        expect(result.error).toContain('does not mean the data is empty');
    });

    it('returns a null account rather than an error for an address never activated', async () => {
        const nodeService = fakeNodeService();
        nodeService.getAccount.mockResolvedValue(null);

        await expect(run(toolsFor(nodeService), NODE_TOOL_NAMES.getAccount, { address: HOLDER })).resolves.toEqual({ success: true, account: null });
    });

    it('caps a transaction page below the point where the result would cut it, and turns ISO times into dates', async () => {
        const nodeService = fakeNodeService();
        nodeService.listAccountTransactions.mockResolvedValue({ items: [], nextCursor: null });
        const tools = toolsFor(nodeService);

        const tooBig = await run(tools, NODE_TOOL_NAMES.listAccountTransactions, { address: HOLDER, limit: 51 });
        await run(tools, NODE_TOOL_NAMES.listAccountTransactions, { address: HOLDER, since: '2025-01-01T00:00:00Z' });

        expect(tooBig).toEqual({ success: false, error: 'limit must be a whole number from 1 to 50.' });
        expect(nodeService.listAccountTransactions).toHaveBeenCalledTimes(1);
        expect(nodeService.listAccountTransactions.mock.calls[0][0]).toMatchObject({
            address: HOLDER,
            since: new Date('2025-01-01T00:00:00Z'),
            limit: 20
        });
    });

    it('rejects a time that is not ISO 8601 before calling the node', async () => {
        const nodeService = fakeNodeService();

        const result = await run(toolsFor(nodeService), NODE_TOOL_NAMES.listAccountTokenTransfers, { address: HOLDER, until: 'last tuesday' });

        expect(result.success).toBe(false);
        expect(result.error).toContain('ISO 8601');
        expect(nodeService.listAccountTokenTransfers).not.toHaveBeenCalled();
    });

    it('shortens a listed row that would not fit its budget, keeping its top-level fields', async () => {
        const nodeService = fakeNodeService();
        const abi = Array.from({ length: 80 }, (_, index) => ({ name: `method${index}`, inputs: [{ name: 'argument', type: 'uint256' }] }));
        nodeService.listAccountTransactions.mockResolvedValue({
            items: [{ txId: 'a'.repeat(64), type: 'CreateSmartContract', parameters: { new_contract: { name: 'Big', abi: { entrys: abi } } } }],
            nextCursor: 'next'
        });

        const result = await run(toolsFor(nodeService), NODE_TOOL_NAMES.listAccountTransactions, { address: HOLDER });

        expect(JSON.stringify(result.transactions[0]).length).toBeLessThanOrEqual(NODE_ROW_BUDGET);
        expect(result.transactions[0].type).toBe('CreateSmartContract');
        expect(result.nextCursor).toBe('next');
    });

    /**
     * Collapsing every level still leaves one capped field per key, and a row
     * with many of them, written by the sender, measured over the budget.
     */
    it('leaves the largest fields out of a row that does not fit even with every level collapsed', async () => {
        const nodeService = fakeNodeService();
        const quotes = '"'.repeat(900);
        const address = { address: HOLDER };
        nodeService.listAccountTransactions.mockResolvedValue({
            items: [{
                txId: 'a'.repeat(64),
                blockNumber: 70123456,
                timestamp: new Date('2025-06-01T00:00:00Z'),
                type: 'TriggerSmartContract',
                status: 'SUCCESS',
                from: address,
                to: address,
                energy: { consumed: 345678, feeSun: 7654321 },
                bandwidth: { consumed: 345, feeSun: 0 },
                contract: { address: HOLDER, method: quotes, parameters: { argument: quotes } },
                memo: quotes,
                parameters: { note: quotes, other: quotes },
                signatures: [quotes, quotes],
                signers: [quotes],
                receipt: { energyTotal: 345678, energyFromCallerResources: 0, energyFeeSun: 7654321, bandwidthUsed: 345, bandwidthFeeSun: 0, withdrawAmountSun: 0, unfreezeAmountSun: 0, withdrawExpireAmountSun: 0 },
                internalTransactions: [{ txId: 'a'.repeat(64), hash: 'ab'.repeat(32), timestamp: new Date('2025-06-01T00:00:00Z'), from: HOLDER, to: HOLDER, note: quotes, rejected: false, values: [{ amount: '1' }], unconfirmed: false }],
                unconfirmed: false
            }],
            nextCursor: null
        });

        const result = await run(toolsFor(nodeService), NODE_TOOL_NAMES.listAccountTransactions, { address: HOLDER });
        const row = result.transactions[0];

        expect(JSON.stringify(row).length).toBeLessThanOrEqual(NODE_ROW_BUDGET);
        expect(row.txId).toBe('a'.repeat(64));
        expect(row.type).toBe('TriggerSmartContract');
        expect(row.omittedFields.length).toBeGreaterThan(0);
        for (const field of row.omittedFields) {
            expect(row).not.toHaveProperty(field);
        }
    });

    it('renders a contract\'s ABI as declaration lines and cuts its code', async () => {
        const nodeService = fakeNodeService();
        nodeService.getContract.mockResolvedValue({
            address: HOLDER,
            name: 'Token',
            bytecode: 'ab'.repeat(5000),
            runtimeCode: '',
            abi: [{ type: 'Function', name: 'totalSupply', stateMutability: 'View', constant: true, payable: false, anonymous: false, inputs: [], outputs: [{ name: '', type: 'uint256' }] }],
            state: { energyUsage: 0, energyFactor: 0, updateCycle: 0 }
        });

        const result = await run(toolsFor(nodeService), NODE_TOOL_NAMES.getContract, { address: HOLDER });

        expect(result.contract.abi).toEqual(['function totalSupply() view returns (uint256)']);
        expect(result.contract.abiEntryCount).toBe(1);
        expect(result.contract.bytecode).toContain('(10000 characters)');
        expect(result.contract.bytecode.length).toBeLessThan(600);
    });

    it('reports the offset of a block\'s next slice, and none on the last one', async () => {
        const nodeService = fakeNodeService();
        const block = { number: 1, transactionCount: 3, transactionOffset: 0, transactions: [{ txId: '1' }, { txId: '2' }] };
        nodeService.getBlock.mockResolvedValueOnce(block).mockResolvedValueOnce({ ...block, transactionOffset: 2, transactions: [{ txId: '3' }] });
        const tools = toolsFor(nodeService);

        const first = await run(tools, NODE_TOOL_NAMES.getBlock, { number: 1, limit: 2 });
        const last = await run(tools, NODE_TOOL_NAMES.getBlock, { number: 1, offset: 2, limit: 2 });

        expect(first.nextOffset).toBe(2);
        expect(first.block.transactions).toHaveLength(2);
        expect(last.nextOffset).toBeNull();
    });

    it('passes a contract call through and describes the events it would emit', async () => {
        const nodeService = fakeNodeService();
        nodeService.callContract.mockResolvedValue({
            success: true,
            message: null,
            returnData: ['00'],
            decoded: ['1'],
            energyUsed: 10,
            energyPenalty: 0,
            events: [{ logIndex: 0, contractAddress: HOLDER, topics: [], data: '' }]
        });

        const result = await run(toolsFor(nodeService), NODE_TOOL_NAMES.callContract, {
            contractAddress: HOLDER,
            functionSignature: 'totalSupply()',
            outputTypes: ['uint256']
        });

        expect(nodeService.callContract).toHaveBeenCalledWith(expect.objectContaining({ functionSignature: 'totalSupply()', outputTypes: ['uint256'] }));
        expect(result.call.decoded).toEqual(['1']);
        expect(result.call.events).toMatchObject({ total: 1, returned: 1, truncated: false });
        expect(result.call.events.logs[0]).toMatchObject({ index: 0 });
    });

    /** Guards against a batch method's simulated logs filling the model's context window. */
    it('caps the simulated event logs a contract call returns and reports the totals', async () => {
        const nodeService = fakeNodeService();
        nodeService.callContract.mockResolvedValue({
            success: true,
            message: null,
            returnData: ['00'],
            decoded: null,
            energyUsed: 10,
            energyPenalty: 0,
            events: Array.from({ length: NODE_LIST_LIMIT + 50 }, (_entry, logIndex) => ({ logIndex, contractAddress: HOLDER, topics: [], data: '' }))
        });

        const result = await run(toolsFor(nodeService), NODE_TOOL_NAMES.callContract, {
            contractAddress: HOLDER,
            functionSignature: 'airdrop(address[])'
        });

        expect(result.call.events).toMatchObject({ total: NODE_LIST_LIMIT + 50, returned: NODE_LIST_LIMIT, truncated: true });
        expect(result.call.events.logs).toHaveLength(NODE_LIST_LIMIT);
    });
});
