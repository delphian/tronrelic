/**
 * @fileoverview Tests for TronGridClient.getTransactionInfoByBlockNum.
 *
 * Why these exist: this is the call behind the operator switch that turns block
 * receipt enrichment on, and every one of its failure modes is silent. A
 * non-array reply reaching the caller would throw inside the sync loop and push
 * a perfectly good block into the backfill queue; a thrown error escaping this
 * method would do the same; and a receipt list that does not round-trip its `id`
 * would attach energy figures to the wrong transactions, which no downstream
 * check can detect because every value involved is a plausible number.
 *
 * The quietest failure is a successful reply that is short. A TronGrid node
 * asked for the receipts of a block it does not hold yet answers HTTP 200 with
 * an empty list. Accepted as it is, that reply stores the block without its
 * energy, fee, log, and internal transaction data and logs nothing. These cases
 * pin the handling: a reply covering fewer transactions than the block holds
 * is retried on its own budget of three, receipts that arrive within that
 * budget are returned, the fullest reply is returned with a warning when
 * every reply is still short afterwards or a later request fails, and
 * transport retries do not use up that budget.
 *
 * The HTTP layer is mocked so each case states exactly what TronGrid replied.
 * The real retry helper runs, because the two retry budgets are part of what
 * is under test, but its waits are skipped so the cases do not sit through
 * real backoff delays.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as BSON from 'bson';
import type { Model } from 'mongoose';
import type { IRetryOptions } from '../../../lib/retry.js';

const { loggerMock } = vi.hoisted(() => ({
    loggerMock: {
        trace: vi.fn(),
        debug: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        fatal: vi.fn()
    }
}));

vi.mock('../logger.js', () => ({ logger: loggerMock }));

vi.mock('../../../lib/http-client.js', () => ({
    httpClient: { post: vi.fn(), get: vi.fn() }
}));

vi.mock('../../../lib/retry.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../lib/retry.js')>();
    return {
        ...actual,
        /**
         * Run the real retry helper with its waits removed, so every retry
         * path is exercised without real backoff delays.
         *
         * @param operation - The call being retried, passed through unchanged.
         * @param options - The caller's retry options, kept as they are except
         *                  for the wait.
         * @returns Whatever the real helper returns.
         */
        retry: <T>(operation: () => Promise<T>, options: IRetryOptions = {}): Promise<T> =>
            actual.retry(operation, { ...options, sleep: async () => undefined })
    };
});

import { httpClient } from '../../../lib/http-client.js';
import { TronGridClient } from '../tron-grid.client.js';
import { TransactionModel } from '../../../database/models/transaction-model.js';
import { BlockModel } from '../../../database/models/block-model.js';
import { toTransactionWriteFields } from '../transaction-write.js';

/** Block height used throughout; no case depends on its particular value. */
const BLOCK_NUMBER = 85_753_457;

/**
 * Build a receipt entry in the shape `/wallet/gettransactioninfobyblocknum`
 * returns, why: every case varies only the id and the energy figure, so the
 * surrounding envelope is factored out rather than repeated per test.
 *
 * @param id - Transaction hash the entry belongs to, which is the field the
 *             caller joins on.
 * @param energyFee - Energy fee in SUN, as the chain reports it.
 * @returns One `TransactionInfo` entry.
 */
function receipt(id: string, energyFee: number) {
    return {
        id,
        blockNumber: BLOCK_NUMBER,
        blockTimeStamp: 1_787_931_852_000,
        fee: energyFee,
        receipt: { energy_usage_total: energyFee * 2, energy_fee: energyFee, result: 'SUCCESS' }
    };
}

/**
 * Build the error `post()` throws for a refused connection, why: a transport
 * failure carries no HTTP status, which is what makes the inner retry treat it
 * as retryable.
 *
 * @returns An error shaped like the one the HTTP client raises.
 */
function connectionRefused(): Error {
    return Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
}

describe('TronGridClient.getTransactionInfoByBlockNum', () => {
    const post = httpClient.post as unknown as ReturnType<typeof vi.fn>;
    let client: TronGridClient;

    beforeEach(() => {
        vi.clearAllMocks();
        post.mockReset();
        client = TronGridClient.getInstance();
    });

    it('asks for the whole block once and returns every receipt in it', async () => {
        post.mockResolvedValue({ data: [receipt('tx-a', 288_900), receipt('tx-b', 0)] });

        const infos = await client.getTransactionInfoByBlockNum(BLOCK_NUMBER, 2);

        // One request for the block, not one per transaction — that ratio is the
        // whole reason this endpoint is used instead of gettransactioninfobyid.
        expect(post).toHaveBeenCalledTimes(1);
        expect(post).toHaveBeenCalledWith(
            expect.stringContaining('/wallet/gettransactioninfobyblocknum'),
            { num: BLOCK_NUMBER },
            expect.anything()
        );
        expect(infos.map((info) => info.id)).toEqual(['tx-a', 'tx-b']);
        expect(infos[0].receipt?.energy_fee).toBe(288_900);
    });

    it('parses the reply with exact integers so an amount beyond 2^53 is not rounded', async () => {
        post.mockResolvedValue({ data: [] });

        await client.getTransactionInfoByBlockNum(BLOCK_NUMBER, 0);

        // The mock skips axios's own response step, so run the parser the
        // request handed axios against a body a plain JSON.parse would round.
        const config = post.mock.calls[0][2] as { responseType?: string; transformResponse?: Array<(data: unknown) => unknown> };
        expect(config.responseType).toBe('text');
        const parsed = config.transformResponse?.[0]('[{"id":"tx-a","withdraw_amount":9007199254740993}]');
        expect(parsed).toEqual([{ id: 'tx-a', withdraw_amount: '9007199254740993' }]);
    });

    it('returns an empty array when a block with no transactions answers with an object', async () => {
        // TRON answers `{}` rather than `[]` for an empty block. Passing that
        // through would reach a caller that is about to map over it.
        post.mockResolvedValue({ data: {} });

        await expect(client.getTransactionInfoByBlockNum(BLOCK_NUMBER, 0)).resolves.toEqual([]);

        // An empty block has nothing to wait for, so its empty answer is
        // complete and must not be retried.
        expect(post).toHaveBeenCalledTimes(1);
        expect(loggerMock.warn).not.toHaveBeenCalled();
    });

    it('returns an empty array rather than throwing when the request fails', async () => {
        // Receipts are enrichment. A block that loses them is still complete and
        // correctly indexed, so a failure here must not fail the block and send it
        // round the backfill queue.
        post.mockRejectedValue(new Error('TronGrid API rate limit exceeded (HTTP 429)'));

        await expect(client.getTransactionInfoByBlockNum(BLOCK_NUMBER, 2)).resolves.toEqual([]);
        expect(loggerMock.error).toHaveBeenCalledWith(
            expect.objectContaining({ blockNumber: BLOCK_NUMBER }),
            'Failed to fetch block transaction receipts'
        );
    });

    it('retries an empty answer for a block that has transactions and returns the receipts once TronGrid serves them', async () => {
        // The reply a node sends for a block it does not hold yet. It is a
        // successful response, so nothing but the transaction count shows that
        // it is not the whole answer.
        post
            .mockResolvedValueOnce({ data: [] })
            .mockResolvedValueOnce({ data: [receipt('tx-a', 288_900), receipt('tx-b', 0)] });

        const infos = await client.getTransactionInfoByBlockNum(BLOCK_NUMBER, 2);

        expect(post).toHaveBeenCalledTimes(2);
        expect(infos.map((info) => info.id)).toEqual(['tx-a', 'tx-b']);
        expect(loggerMock.warn).toHaveBeenCalledTimes(1);
        expect(loggerMock.warn).toHaveBeenCalledWith(
            expect.objectContaining({ blockNumber: BLOCK_NUMBER, transactionCount: 2, receiptCount: 0, attempt: 1 }),
            expect.stringContaining('retrying getTransactionInfoByBlockNum')
        );
    });

    it('retries an answer that covers only some of the transactions', async () => {
        post
            .mockResolvedValueOnce({ data: [receipt('tx-a', 288_900)] })
            .mockResolvedValueOnce({ data: [receipt('tx-a', 288_900), receipt('tx-b', 0)] });

        const infos = await client.getTransactionInfoByBlockNum(BLOCK_NUMBER, 2);

        expect(post).toHaveBeenCalledTimes(2);
        expect(infos).toHaveLength(2);
    });

    it('does not accept a repeated receipt as covering a second transaction', async () => {
        // The caller joins receipts to transactions by id, so two entries for
        // one transaction still leave the other without a receipt.
        post
            .mockResolvedValueOnce({ data: [receipt('tx-a', 288_900), receipt('tx-a', 288_900)] })
            .mockResolvedValueOnce({ data: [receipt('tx-a', 288_900), receipt('tx-b', 0)] });

        const infos = await client.getTransactionInfoByBlockNum(BLOCK_NUMBER, 2);

        expect(post).toHaveBeenCalledTimes(2);
        expect(infos.map((info) => info.id)).toEqual(['tx-a', 'tx-b']);
    });

    it('returns what arrived and logs a warning when the answer is still short after three retries', async () => {
        post.mockResolvedValue({ data: [receipt('tx-a', 288_900)] });

        const infos = await client.getTransactionInfoByBlockNum(BLOCK_NUMBER, 2);

        // The first attempt plus three retries. A larger count would mean the
        // budget had grown, and every extra retry stalls the single fetch worker.
        expect(post).toHaveBeenCalledTimes(4);
        // The block is still committed, so the receipts that did arrive are
        // kept, and the caller marks the block's receipts incomplete.
        expect(infos.map((info) => info.id)).toEqual(['tx-a']);
        // Three retry warnings and the final one. The final one is the only
        // line an operator has for a block stored without all its receipts.
        expect(loggerMock.warn).toHaveBeenCalledTimes(4);
        expect(loggerMock.warn).toHaveBeenLastCalledWith(
            { blockNumber: BLOCK_NUMBER, transactionCount: 2, receiptCount: 1, upstreamError: null },
            expect.stringContaining('after every retry')
        );
        expect(loggerMock.error).not.toHaveBeenCalled();
    });

    it('keeps the fullest answer when a later retry comes back emptier', async () => {
        // TronGrid spreads the retries over several nodes, so the attempt that
        // served a receipt can be followed by one holding nothing. Returning the
        // last answer would drop energy and bandwidth figures that nothing
        // refetches for MongoDB or for the observers.
        post
            .mockResolvedValueOnce({ data: [receipt('tx-a', 288_900)] })
            .mockResolvedValue({ data: [] });

        const infos = await client.getTransactionInfoByBlockNum(BLOCK_NUMBER, 2);

        expect(post).toHaveBeenCalledTimes(4);
        expect(infos.map((info) => info.id)).toEqual(['tx-a']);
        expect(loggerMock.warn).toHaveBeenLastCalledWith(
            expect.objectContaining({ transactionCount: 2, receiptCount: 1 }),
            expect.stringContaining('after every retry')
        );
    });

    it('keeps the receipts an earlier attempt served when a later request fails outright', async () => {
        // A transport failure is not a not-yet-served error, so it ends the
        // attempts. The receipts already in hand must survive it.
        post
            .mockResolvedValueOnce({ data: [receipt('tx-a', 288_900)] })
            .mockRejectedValue(connectionRefused());

        const infos = await client.getTransactionInfoByBlockNum(BLOCK_NUMBER, 2);

        expect(infos.map((info) => info.id)).toEqual(['tx-a']);
        expect(loggerMock.error).toHaveBeenCalledWith(
            expect.objectContaining({ blockNumber: BLOCK_NUMBER, receiptCount: 1 }),
            'Failed to fetch block transaction receipts'
        );
    });

    it('treats an error body sent with HTTP 200 as a short answer and logs its text', async () => {
        // java-tron reports some failures in a 200 body. It is not a receipt
        // list, and its text is what tells a failing node from one that is behind.
        post.mockResolvedValue({ data: { Error: 'class java.lang.NullPointerException : null' } });

        const infos = await client.getTransactionInfoByBlockNum(BLOCK_NUMBER, 2);

        expect(post).toHaveBeenCalledTimes(4);
        expect(infos).toEqual([]);
        expect(loggerMock.warn).toHaveBeenLastCalledWith(
            expect.objectContaining({ receiptCount: 0, upstreamError: 'class java.lang.NullPointerException : null' }),
            expect.stringContaining('after every retry')
        );
    });

    it('does not count a transport retry against the not-yet-served budget', async () => {
        // A refused connection is retried by the inner transport loop. If it
        // also used up one of the three not-yet-served retries, the receipts
        // would be given up on before the fifth reply that finally carries them.
        post
            .mockRejectedValueOnce(connectionRefused())
            .mockResolvedValueOnce({ data: [] })
            .mockResolvedValueOnce({ data: [] })
            .mockResolvedValueOnce({ data: [] })
            .mockResolvedValueOnce({ data: [receipt('tx-a', 288_900), receipt('tx-b', 0)] });

        const infos = await client.getTransactionInfoByBlockNum(BLOCK_NUMBER, 2);

        expect(post).toHaveBeenCalledTimes(5);
        expect(infos.map((info) => info.id)).toEqual(['tx-a', 'tx-b']);
    });
});

/**
 * Puts an update through the two steps that decide what MongoDB actually stores:
 * Mongoose's schema cast, then BSON serialization.
 *
 * Both steps matter and neither alone is the answer. The cast decides whether a
 * schema default is reinstated, and serialization decides whether an undefined
 * value becomes a stored null or disappears. Asserting on the cast object alone
 * would be misleading, because a key holding `undefined` is still a key in
 * JavaScript while being nothing at all on disk.
 *
 * @param model - The model whose schema does the casting. Generic rather than a
 *                union of the two models used here, because a union of Mongoose
 *                model types makes `where()` unresolvable against its overloads.
 * @param update - The `$set` document the sync pipeline would submit.
 * @returns The document as it would be written, with absent fields genuinely
 *          absent.
 */
function persistedFields<TDoc>(
    model: Model<TDoc>,
    update: Record<string, unknown>
): Record<string, unknown> {
    const query = model.where({ _id: '000000000000000000000000' });
    query.setOptions({ upsert: true });
    query.setUpdate({ $set: update });
    query.cast(model as never);

    const cast = query.getUpdate() as { $set?: Record<string, unknown> };
    const written = BSON.deserialize(BSON.serialize(cast.$set ?? {}));

    return written;
}

describe('what block sync actually persists', () => {
    it('stores no energy or bandwidth field when receipts were not fetched', () => {
        // The "off costs nothing" guarantee rests on an undefined value reaching
        // disk as nothing at all. If a future Mongoose or BSON version stored a
        // null instead, every transaction would quietly gain two null fields and
        // the disabled path would start costing storage with no code change.
        const written = persistedFields(TransactionModel, {
            txId: 'tx-a',
            energy: undefined,
            bandwidth: undefined
        });

        expect(Object.keys(written)).toEqual(['txId']);
    });

    it('stores no internalTransactions field when the transaction triggered none', () => {
        // Omitted rather than `[]`, and no schema default may reinstate it on
        // upsert. That combination is what saves roughly 12 KB per block, and it
        // is only true because both the cast and the serializer drop it.
        const written = persistedFields(TransactionModel, {
            txId: 'tx-a',
            internalTransactions: undefined
        });

        expect(written).not.toHaveProperty('internalTransactions');
        expect(Object.keys(written)).toEqual(['txId']);
    });

    it('still stores internalTransactions when the transaction did trigger some', () => {
        const written = persistedFields(TransactionModel, {
            txId: 'tx-a',
            internalTransactions: [{ hash: 'internal-1' }]
        });

        expect(written.internalTransactions).toHaveLength(1);
    });

    it('stores no transactionIndex field, which only observers read', () => {
        // Every transaction delivered to observers carries its position in the
        // block, and the commit builds its `$set` from that same payload. The
        // position is not written because no stored read uses it, and it would
        // add bytes to every document in the collection. The schema cast keeps
        // an undeclared field on this path, so `toTransactionWriteFields` is
        // the only thing leaving it out.
        const payload = {
            txId: 'tx-a',
            blockNumber: BLOCK_NUMBER,
            transactionIndex: 99,
            timestamp: new Date(1_787_931_852_000),
            type: 'DelegateResourceContract',
            from: { address: 'TFrom' },
            to: { address: 'TTo' }
        };

        const written = persistedFields(TransactionModel, toTransactionWriteFields(payload));

        expect(written).not.toHaveProperty('transactionIndex');
        expect(written.blockNumber).toBe(BLOCK_NUMBER);
    });

    it('stores no tokenTransfer field, which is decoded from stored call data', () => {
        // Observers receive the decoded TRC20 movement, but the call data it
        // comes from is already stored under contract.parameters.rawData, so
        // writing the decoded copy would duplicate bytes on every token transfer.
        const payload = {
            txId: 'tx-b',
            blockNumber: BLOCK_NUMBER,
            timestamp: new Date(1_787_931_852_000),
            type: 'TriggerSmartContract',
            from: { address: 'TFrom' },
            to: { address: 'TContract' },
            tokenTransfer: {
                contractAddress: 'TContract',
                method: 'transfer' as const,
                from: 'TFrom',
                to: 'TTo',
                rawAmount: '1000000'
            }
        };

        const written = persistedFields(TransactionModel, toTransactionWriteFields(payload));

        expect(written).not.toHaveProperty('tokenTransfer');
        expect(written.txId).toBe('tx-b');
    });

    it('stores no decoded events, token transfers, or internal transfers', () => {
        // A busy block carries hundreds of event logs. They reach observers
        // only; writing them onto every transaction document would grow the
        // largest collection by the volume the plan keeps out of MongoDB.
        const payload = {
            txId: 'tx-c',
            blockNumber: BLOCK_NUMBER,
            timestamp: new Date(1_787_931_852_000),
            type: 'TriggerSmartContract',
            from: { address: 'TFrom' },
            to: { address: 'TRouter' },
            events: [{ eventId: 'tx-c:0', txId: 'tx-c', logIndex: 0, contractAddress: 'TToken', topics: [], data: '' }],
            tokenTransfers: [{
                eventId: 'tx-c:0',
                txId: 'tx-c',
                logIndex: 0,
                source: 'log' as const,
                standard: 'trc20' as const,
                contractAddress: 'TToken',
                from: 'TPool',
                to: 'TUser',
                rawAmount: '5'
            }],
            internalTransfers: [{
                txId: 'tx-c',
                internalIndex: 0,
                from: 'TPool',
                to: 'TUser',
                rawAmount: '1',
                note: 'call',
                rejected: false
            }]
        };

        const written = persistedFields(TransactionModel, toTransactionWriteFields(payload));

        expect(written).not.toHaveProperty('events');
        expect(written).not.toHaveProperty('tokenTransfers');
        expect(written).not.toHaveProperty('internalTransfers');
        expect(written.txId).toBe('tx-c');
    });

    it('stores receiptsFetched on the block document in both states', () => {
        // The flag separates a measured zero from an unmeasured one, so it has to
        // survive as a real boolean rather than being dropped as an unknown path
        // — and `false` in particular must be stored, not treated as empty.
        expect(persistedFields(BlockModel, { receiptsFetched: true })).toEqual({ receiptsFetched: true });
        expect(persistedFields(BlockModel, { receiptsFetched: false })).toEqual({ receiptsFetched: false });
    });
});
