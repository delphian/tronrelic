/**
 * Tests for TransactionDetailService — the read-through, permanently-cached
 * transaction lookup. Covers the orchestration that matters: cache hits avoid
 * the provider, misses fetch both replies and cache them as they arrived,
 * repeat lookups serve from cache, batches fill only their misses, ids are
 * de-duplicated, and a transaction the provider has no part of returns null.
 * The decoding itself is tested in `buildTransactionDetail.test.ts`.
 *
 * The failure cases pin the two ways the lookup used to give wrong answers.
 * A transaction served without its receipt was cached for good with no block
 * number, fee, or time; it must now throw and cache nothing. A provider
 * failure was reported as null, which reads as "no such transaction"; it must
 * now reject.
 *
 * A document holding a decoded summary instead of the two replies is the shape
 * older versions cached. It must be treated as a miss and replaced, or the
 * transactions cached before the change would never gain their full detail.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { IDatabaseService } from '@/types';
import { TransactionDetailService } from '../transaction-detail.service.js';
import { TransactionNotYetAvailableError } from '../TransactionNotYetAvailableError.js';
import type { TronGridClient, TronGridTransaction, TronGridTransactionInfo } from '../tron-grid.client.js';
import { createMockDatabaseService } from '../../../tests/vitest/mocks/database-service.js';

const COLLECTION = 'core_transaction_details';
const HEX_ADDRESS = '41a614f803b6fd780986a42c78ec9c7f77e6ded13c';

// Real TRON transaction ids are 64-char hex; the service validates this shape
// and drops anything else, so test fixtures must use well-formed ids.
const TX_CACHED = 'a'.repeat(64);
const TX_MISS = 'b'.repeat(64);
const TX_PERSIST = 'c'.repeat(64);
const TX_BATCH_HIT = 'd'.repeat(64);
const TX_BATCH_MISS = 'e'.repeat(64);
const TX_DUP = 'f'.repeat(64);
const TX_GONE = '0'.repeat(64);

/** Build a minimal raw transaction (TransferContract) for the given id. */
function rawTransfer(txId: string): TronGridTransaction {
    return {
        txID: txId,
        raw_data: {
            ref_block_bytes: '0000',
            ref_block_hash: '0000000000000000',
            timestamp: 1_700_000_000_000,
            contract: [{
                type: 'TransferContract',
                parameter: { value: { owner_address: HEX_ADDRESS, to_address: HEX_ADDRESS, amount: 1_000_000 } }
            }]
        },
        ret: [{ contractRet: 'SUCCESS', fee: 0 }]
    } as unknown as TronGridTransaction;
}

/** Build the matching receipt for the given id. */
function infoFor(txId: string, blockNumber = 555): TronGridTransactionInfo {
    return {
        id: txId,
        fee: 1100,
        blockNumber,
        blockTimeStamp: 1_700_000_000_000,
        receipt: { energy_usage_total: 0, energy_fee: 0, net_usage: 268, net_fee: 1100, result: 'SUCCESS' }
    } as TronGridTransactionInfo;
}

/** Build a cache document in the shape the service stores: both replies as they arrived. */
function cachedPair(txId: string, blockNumber: number): Record<string, unknown> {
    return { txId, transaction: rawTransfer(txId), receipt: infoFor(txId, blockNumber), cachedAt: new Date() };
}

interface MockProvider {
    getTransactionById: ReturnType<typeof vi.fn>;
    getTransactionInfo: ReturnType<typeof vi.fn>;
}

describe('TransactionDetailService', () => {
    let database: IDatabaseService;
    let provider: MockProvider;
    let service: TransactionDetailService;

    beforeEach(() => {
        // Reset the singleton so each test wires fresh mocks.
        (TransactionDetailService as unknown as { instance: TransactionDetailService | null }).instance = null;
        database = createMockDatabaseService();
        provider = {
            getTransactionById: vi.fn(),
            getTransactionInfo: vi.fn()
        };
        TransactionDetailService.setDependencies(database, provider as unknown as TronGridClient);
        service = TransactionDetailService.getInstance();
    });

    it('serves a cache hit without calling the provider', async () => {
        await database.insertOne(COLLECTION, cachedPair(TX_CACHED, 999));

        const tx = await service.getTransactionById(TX_CACHED);

        expect(tx?.blockNumber).toBe(999);
        expect(tx?.receipt.bandwidth).toEqual({ used: 268, feeSun: 1100 });
        expect(provider.getTransactionById).not.toHaveBeenCalled();
        expect(provider.getTransactionInfo).not.toHaveBeenCalled();
    });

    it('fills a miss from the provider and maps chain fields', async () => {
        provider.getTransactionById.mockResolvedValue(rawTransfer(TX_MISS));
        provider.getTransactionInfo.mockResolvedValue(infoFor(TX_MISS));

        const tx = await service.getTransactionById(TX_MISS);

        expect(tx).toMatchObject({
            txId: TX_MISS,
            blockNumber: 555,
            type: 'TransferContract',
            status: 'SUCCESS',
            amountSun: 1_000_000,
            feeSun: 1100,
            bandwidth: { consumed: 268, feeSun: 1100 }
        });
        // energy was neither consumed nor charged → omitted entirely.
        expect(tx?.energy).toBeUndefined();
        // No native contract call → no contract detail on a plain transfer.
        expect(tx?.contract).toBeUndefined();
        expect(tx?.memo).toBeNull();
    });

    it('caches both replies exactly as the provider sent them', async () => {
        const rawTx = rawTransfer(TX_MISS);
        const info = infoFor(TX_MISS);
        provider.getTransactionById.mockResolvedValue(rawTx);
        provider.getTransactionInfo.mockResolvedValue(info);

        await service.getTransactionById(TX_MISS);

        const stored = await database.find<Record<string, unknown>>(COLLECTION, { txId: TX_MISS });
        expect(stored).toHaveLength(1);
        expect(stored[0]).toMatchObject({ txId: TX_MISS, transaction: rawTx, receipt: info });
    });

    it('persists a miss so the next lookup is a cache hit', async () => {
        provider.getTransactionById.mockResolvedValue(rawTransfer(TX_PERSIST));
        provider.getTransactionInfo.mockResolvedValue(infoFor(TX_PERSIST));

        await service.getTransactionById(TX_PERSIST);
        await service.getTransactionById(TX_PERSIST);

        expect(provider.getTransactionById).toHaveBeenCalledTimes(1);
        expect(provider.getTransactionInfo).toHaveBeenCalledTimes(1);
    });

    it('replaces a document in the older summary shape with the two replies', async () => {
        await database.insertOne(COLLECTION, {
            txId: TX_CACHED, blockNumber: 1, timestamp: new Date(), type: 'TransferContract',
            status: 'SUCCESS', from: { address: 'a' }, to: { address: 'b' }, feeSun: 0, memo: null
        });
        provider.getTransactionById.mockResolvedValue(rawTransfer(TX_CACHED));
        provider.getTransactionInfo.mockResolvedValue(infoFor(TX_CACHED));

        const tx = await service.getTransactionById(TX_CACHED);

        expect(tx?.blockNumber).toBe(555);
        expect(provider.getTransactionById).toHaveBeenCalledTimes(1);
        const stored = await database.find<Record<string, unknown>>(COLLECTION, { txId: TX_CACHED });
        expect(stored).toHaveLength(1);
        expect(stored[0].receipt).toBeDefined();
        expect(stored[0].from).toBeUndefined();
    });

    it('fills only the misses in a batch', async () => {
        await database.insertOne(COLLECTION, cachedPair(TX_BATCH_HIT, 1));
        provider.getTransactionById.mockResolvedValue(rawTransfer(TX_BATCH_MISS));
        provider.getTransactionInfo.mockResolvedValue(infoFor(TX_BATCH_MISS));

        const txs = await service.getTransactionsByIds([TX_BATCH_HIT, TX_BATCH_MISS]);

        expect(txs.map(t => t.txId).sort()).toEqual([TX_BATCH_HIT, TX_BATCH_MISS].sort());
        expect(provider.getTransactionById).toHaveBeenCalledTimes(1);
        expect(provider.getTransactionById).toHaveBeenCalledWith(TX_BATCH_MISS);
    });

    it('de-duplicates repeated ids into a single provider fetch', async () => {
        provider.getTransactionById.mockResolvedValue(rawTransfer(TX_DUP));
        provider.getTransactionInfo.mockResolvedValue(infoFor(TX_DUP));

        const txs = await service.getTransactionsByIds([TX_DUP, TX_DUP, TX_DUP]);

        expect(txs).toHaveLength(1);
        expect(provider.getTransactionById).toHaveBeenCalledTimes(1);
    });

    it('returns null when the provider has neither part of the transaction', async () => {
        provider.getTransactionById.mockResolvedValue(null);
        provider.getTransactionInfo.mockResolvedValue(null);

        expect(await service.getTransactionById(TX_GONE)).toBeNull();
    });

    it('throws and caches nothing when the transaction arrives without its receipt', async () => {
        provider.getTransactionById.mockResolvedValue(rawTransfer(TX_MISS));
        provider.getTransactionInfo.mockResolvedValueOnce(null).mockResolvedValueOnce(infoFor(TX_MISS));

        await expect(service.getTransactionById(TX_MISS)).rejects.toBeInstanceOf(TransactionNotYetAvailableError);
        expect(await database.find(COLLECTION, {})).toHaveLength(0);

        // Nothing was cached, so the next lookup asks the provider again and
        // gets the complete record once the receipt is served.
        const tx = await service.getTransactionById(TX_MISS);
        expect(tx?.blockNumber).toBe(555);
        expect(provider.getTransactionInfo).toHaveBeenCalledTimes(2);
    });

    it('throws when the receipt arrives without the transaction', async () => {
        provider.getTransactionById.mockResolvedValue(null);
        provider.getTransactionInfo.mockResolvedValue(infoFor(TX_MISS));

        await expect(service.getTransactionById(TX_MISS)).rejects.toBeInstanceOf(TransactionNotYetAvailableError);
        expect(await database.find(COLLECTION, {})).toHaveLength(0);
    });

    it('rejects rather than returning null when a provider request fails', async () => {
        provider.getTransactionById.mockResolvedValue(rawTransfer(TX_MISS));
        provider.getTransactionInfo.mockRejectedValue(new Error('connect ECONNREFUSED'));

        await expect(service.getTransactionById(TX_MISS)).rejects.toThrow('connect ECONNREFUSED');
        expect(await database.find(COLLECTION, {})).toHaveLength(0);
    });

    it('leaves a half-served transaction out of a batch', async () => {
        provider.getTransactionById.mockImplementation(async (id: string) => rawTransfer(id));
        provider.getTransactionInfo.mockImplementation(async (id: string) => (id === TX_BATCH_MISS ? infoFor(id) : null));

        const txs = await service.getTransactionsByIds([TX_BATCH_MISS, TX_MISS]);

        expect(txs.map(t => t.txId)).toEqual([TX_BATCH_MISS]);
    });
});
