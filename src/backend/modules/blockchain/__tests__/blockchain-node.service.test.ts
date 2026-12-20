/**
 * Tests for BlockchainNodeService, the one place that reads a TRON node and
 * its history index live.
 *
 * The transport is faked, so these tests pin what the service sends and how
 * it reads the replies: input is checked before any request goes out, every
 * request asks for base58 addresses, the history filters map onto the index's
 * own parameter names, a refusal hidden in a successful reply is thrown rather
 * than read as empty, delegation pages cost one request per counterparty, and
 * a contract call never runs with arguments encoded for another method.
 */
import TronWeb from 'tronweb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BlockchainNodeService } from '../node/BlockchainNodeService.js';
import type { INodeTransport } from '../node/INodeTransport.js';
import { NodeQueryInputError } from '../node/NodeQueryInputError.js';

vi.mock('../../../lib/recoverTransactionSigners.js', () => ({
    recoverTransactionSigners: vi.fn(() => [])
}));

const HOLDER = 'TMoRxdQEKXKPThrskk7sMwsHzej3WgnRC8';
const RECEIVER = 'TGNuLPkkgsf42xdRSXYpVSqUvtFT4HEupg';
const LENDER = 'TJvaAeFb8Lykt9RQcVyyTFN2iDvGMuyD4M';
const USDT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';

/** A transport whose replies each test sets. */
function fakeTransport(): { transport: INodeTransport; nodePost: ReturnType<typeof vi.fn>; indexGet: ReturnType<typeof vi.fn> } {
    const nodePost = vi.fn();
    const indexGet = vi.fn();
    return { transport: { nodePost, indexGet } as unknown as INodeTransport, nodePost, indexGet };
}

/** An address in the `0x` hex form the ABI coder needs inside an array or tuple, to build the expected encoding. */
function abiHex(address: string): string {
    return `0x${TronWeb.address.toHex(address).slice(2)}`;
}

describe('BlockchainNodeService', () => {
    let nodePost: ReturnType<typeof vi.fn>;
    let indexGet: ReturnType<typeof vi.fn>;
    let service: BlockchainNodeService;

    beforeEach(() => {
        (BlockchainNodeService as unknown as { instance: BlockchainNodeService | null }).instance = null;
        const fake = fakeTransport();
        nodePost = fake.nodePost;
        indexGet = fake.indexGet;
        BlockchainNodeService.setDependencies(fake.transport);
        service = BlockchainNodeService.getInstance();
    });

    it('refuses to hand out an instance before it is wired', () => {
        (BlockchainNodeService as unknown as { instance: BlockchainNodeService | null }).instance = null;

        expect(() => BlockchainNodeService.getInstance()).toThrow(/setDependencies/);
    });

    describe('getAccount', () => {
        it('rejects a mistyped address before sending anything', async () => {
            // The last character is changed, so the checksum fails.
            await expect(service.getAccount('TMoRxdQEKXKPThrskk7sMwsHzej3WgnRC9')).rejects.toBeInstanceOf(NodeQueryInputError);
            expect(nodePost).not.toHaveBeenCalled();
        });

        it('returns null for an address never activated, without reading its resources', async () => {
            nodePost.mockResolvedValueOnce({});

            await expect(service.getAccount(HOLDER)).resolves.toBeNull();
            expect(nodePost).toHaveBeenCalledTimes(1);
        });

        it('reads the account and its resources with base58 addresses', async () => {
            nodePost
                .mockResolvedValueOnce({ address: HOLDER, balance: 7 })
                .mockResolvedValueOnce({ EnergyLimit: 581 });

            const account = await service.getAccount(HOLDER);

            expect(nodePost).toHaveBeenNthCalledWith(1, '/wallet/getaccount', { address: HOLDER, visible: true });
            expect(nodePost).toHaveBeenNthCalledWith(2, '/wallet/getaccountresource', { address: HOLDER, visible: true });
            expect(account?.balanceSun).toBe(7);
            expect(account?.resources.energy.limit).toBe(581);
        });

        it('throws when java-tron refuses the request inside a successful reply, rather than reading it as empty', async () => {
            nodePost.mockResolvedValueOnce({ Error: 'class org.tron.core.services.http.JsonFormat$ParseException' });

            const failure = service.getAccount(HOLDER);

            await expect(failure).rejects.toThrow(/refused/);
            await expect(failure).rejects.not.toBeInstanceOf(NodeQueryInputError);
        });
    });

    describe('getDelegations', () => {
        it('reads each counterparty in both directions and pages by position', async () => {
            nodePost.mockImplementation(async (path: string, payload: Record<string, unknown>) => {
                if (path === '/wallet/getdelegatedresourceaccountindexv2') {
                    return { account: HOLDER, toAccounts: [RECEIVER, USDT], fromAccounts: [LENDER] };
                }
                return { delegatedResource: [{ from: payload.fromAddress, to: payload.toAddress, frozen_balance_for_energy: 1 }] };
            });

            const first = await service.getDelegations(HOLDER, { limit: 2 });
            const second = await service.getDelegations(HOLDER, { limit: 2, cursor: first.nextCursor ?? undefined });

            expect(first.delegatedToCount).toBe(2);
            expect(first.receivedFromCount).toBe(1);
            expect(first.items.map(item => item.to)).toEqual([RECEIVER, USDT]);
            expect(first.nextCursor).toBe('2');
            expect(second.items).toEqual([{ from: LENDER, to: HOLDER, energySun: 1, bandwidthSun: 0 }]);
            expect(second.nextCursor).toBeNull();
            // One index read and two pair reads for the first page, one index read and one pair read for the second.
            expect(nodePost).toHaveBeenCalledTimes(5);
        });

        it('rejects a cursor past the end of the counterparty list', async () => {
            nodePost.mockResolvedValueOnce({ account: HOLDER, toAccounts: [RECEIVER] });

            await expect(service.getDelegations(HOLDER, { cursor: '5' })).rejects.toBeInstanceOf(NodeQueryInputError);
        });

        it('rejects a page larger than the cap, since each counterparty is one request', async () => {
            await expect(service.getDelegations(HOLDER, { limit: 26 })).rejects.toBeInstanceOf(NodeQueryInputError);
            expect(nodePost).not.toHaveBeenCalled();
        });
    });

    describe('account history listings', () => {
        it('maps every filter onto the index\'s own parameter names', async () => {
            indexGet.mockResolvedValueOnce({ success: true, data: [], meta: { fingerprint: 'abc123' } });

            const page = await service.listAccountTransactions({
                address: HOLDER,
                direction: 'from',
                since: new Date('2025-01-01T00:00:00Z'),
                until: new Date('2025-02-01T00:00:00Z'),
                order: 'asc',
                limit: 10,
                cursor: 'prev456'
            });

            expect(indexGet).toHaveBeenCalledWith(`/v1/accounts/${HOLDER}/transactions`, {
                limit: 10,
                order_by: 'block_timestamp,asc',
                only_confirmed: true,
                fingerprint: 'prev456',
                min_timestamp: Date.parse('2025-01-01T00:00:00Z'),
                max_timestamp: Date.parse('2025-02-01T00:00:00Z'),
                only_from: true
            });
            expect(page).toEqual({ items: [], nextCursor: 'abc123' });
        });

        it('leaves unconfirmed entries in when asked and reports the last page with a null cursor', async () => {
            indexGet.mockResolvedValueOnce({ success: true, data: [], meta: {} });

            const page = await service.listAccountInternalTransactions({ address: HOLDER, onlyConfirmed: false });

            expect(indexGet.mock.calls[0][1]).not.toHaveProperty('only_confirmed');
            expect(page.nextCursor).toBeNull();
        });

        it('filters token transfers by one token contract', async () => {
            indexGet.mockResolvedValueOnce({ success: true, data: [] });

            await service.listAccountTokenTransfers({ address: HOLDER, tokenContract: USDT, direction: 'to' });

            expect(indexGet).toHaveBeenCalledWith(`/v1/accounts/${HOLDER}/transactions/trc20`, expect.objectContaining({
                contract_address: USDT,
                only_to: true
            }));
        });

        it('rejects a token filter on a listing that has none', async () => {
            await expect(service.listAccountTransactions({ address: HOLDER, tokenContract: USDT })).rejects.toBeInstanceOf(NodeQueryInputError);
        });

        it('rejects a window that ends before it starts', async () => {
            await expect(service.listAccountTransactions({
                address: HOLDER,
                since: new Date('2025-02-01T00:00:00Z'),
                until: new Date('2025-01-01T00:00:00Z')
            })).rejects.toThrow(/since must not be later than until/);
        });

        it('throws when the index reports a failure in a successful reply', async () => {
            indexGet.mockResolvedValueOnce({ success: false, error: 'something broke' });

            await expect(service.listAccountTransactions({ address: HOLDER })).rejects.toThrow(/refused/);
        });
    });

    describe('listContractEvents', () => {
        it('sends the event name, block, and window under the index\'s names', async () => {
            indexGet.mockResolvedValueOnce({ success: true, data: [] });

            await service.listContractEvents({
                contractAddress: USDT,
                eventName: 'Transfer',
                blockNumber: 89025357,
                since: new Date(1000)
            });

            expect(indexGet).toHaveBeenCalledWith(`/v1/contracts/${USDT}/events`, expect.objectContaining({
                event_name: 'Transfer',
                block_number: 89025357,
                min_block_timestamp: 1000
            }));
        });

        it('rejects an event name that is not an identifier', async () => {
            await expect(service.listContractEvents({ contractAddress: USDT, eventName: 'Transfer&x=1' })).rejects.toBeInstanceOf(NodeQueryInputError);
        });
    });

    describe('getBlock', () => {
        it('asks for a numbered block, or the latest when no number is given', async () => {
            nodePost.mockResolvedValue({});

            await service.getBlock({ number: 60000000 });
            await service.getBlock({});

            expect(nodePost).toHaveBeenNthCalledWith(1, '/wallet/getblock', { id_or_num: '60000000', detail: true });
            expect(nodePost).toHaveBeenNthCalledWith(2, '/wallet/getblock', { detail: true });
        });
    });

    describe('callContract', () => {
        it('encodes typed arguments and runs the call as the zero address by default', async () => {
            nodePost.mockResolvedValueOnce({ result: { result: true }, constant_result: [''], transaction: { ret: [{}] } });

            await service.callContract({
                contractAddress: USDT,
                functionSignature: 'balanceOf( address )',
                arguments: [{ type: 'address', value: HOLDER }]
            });

            expect(nodePost).toHaveBeenCalledWith('/wallet/triggerconstantcontract', {
                owner_address: 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb',
                contract_address: USDT,
                function_selector: 'balanceOf(address)',
                parameter: TronWeb.utils.abi.encodeParams(['address'], [HOLDER]).slice(2),
                visible: true
            });
        });

        /**
         * TronWeb converts base58 only for a top-level address, so an address
         * inside an array or tuple failed to encode before the service rewrote
         * it as hex.
         */
        it('accepts base58 addresses inside arrays and tuples', async () => {
            nodePost.mockResolvedValue({ result: { result: true }, constant_result: [''], transaction: { ret: [{}] } });

            await service.callContract({
                contractAddress: USDT,
                functionSignature: 'batch(address[])',
                arguments: [{ type: 'address[]', value: [HOLDER, USDT] }]
            });
            await service.callContract({
                contractAddress: USDT,
                functionSignature: 'pay((address,uint256))',
                arguments: [{ type: '(address,uint256)', value: [HOLDER, '5'] }]
            });

            expect(nodePost.mock.calls[0][1].parameter).toBe(TronWeb.utils.abi.encodeParams(['address[]'], [[abiHex(HOLDER), abiHex(USDT)]]).slice(2));
            expect(nodePost.mock.calls[1][1].parameter).toBe(TronWeb.utils.abi.encodeParams(['(address,uint256)'], [[abiHex(HOLDER), '5']]).slice(2));
        });

        it('refuses arguments whose types do not match the signature', async () => {
            await expect(service.callContract({
                contractAddress: USDT,
                functionSignature: 'transfer(address,uint256)',
                arguments: [{ type: 'address', value: HOLDER }]
            })).rejects.toThrow(/must match the signature/);
            expect(nodePost).not.toHaveBeenCalled();
        });

        it('refuses a method that takes arguments when none are given', async () => {
            await expect(service.callContract({ contractAddress: USDT, functionSignature: 'balanceOf(address)' }))
                .rejects.toBeInstanceOf(NodeQueryInputError);
        });

        it('refuses both argument forms at once', async () => {
            await expect(service.callContract({
                contractAddress: USDT,
                functionSignature: 'balanceOf(address)',
                arguments: [{ type: 'address', value: HOLDER }],
                parameterHex: '00'.repeat(32)
            })).rejects.toThrow(/not both/);
        });

        it('refuses a value that does not fit its type, with the encoder\'s reason', async () => {
            await expect(service.callContract({
                contractAddress: USDT,
                functionSignature: 'allowance(uint256)',
                arguments: [{ type: 'uint256', value: 'abc' }]
            })).rejects.toThrow(/does not fit its type/);
        });

        it('passes pre-encoded arguments through without the 0x prefix', async () => {
            nodePost.mockResolvedValueOnce({ result: { result: true }, constant_result: [''] });

            await service.callContract({ contractAddress: USDT, functionSignature: 'balanceOf(address)', parameterHex: `0x${'00'.repeat(32)}` });

            expect(nodePost.mock.calls[0][1].parameter).toBe('00'.repeat(32));
        });

        /**
         * A typed string argument can encode to as large a payload as raw hex,
         * and an oversized one would go through the node queue block sync shares.
         */
        it('refuses an oversized payload in either argument form', async () => {
            await expect(service.callContract({
                contractAddress: USDT,
                functionSignature: 'echo(string)',
                arguments: [{ type: 'string', value: 'a'.repeat(20_000) }]
            })).rejects.toThrow(/encoded arguments must be at most/);
            await expect(service.callContract({
                contractAddress: USDT,
                functionSignature: 'balanceOf(address)',
                parameterHex: '00'.repeat(32 * 400)
            })).rejects.toThrow(/encoded arguments must be at most/);

            expect(nodePost).not.toHaveBeenCalled();
        });
    });
});
