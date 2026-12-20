/**
 * @fileoverview Tests for TronGridClient.getTransactionById and getTransactionInfo.
 *
 * Why these exist: the transaction detail cache is permanent and trusts what
 * these two methods return. A node answers HTTP 200 with an empty object both
 * for an unknown id and for a receipt it has not served yet, and returning
 * that object as a receipt once put a record with no block number, fee, or
 * time into the cache for good. Both methods also used to return null on a
 * network failure, which every caller read as "no such transaction". These
 * cases pin the rules: an empty reply is null, a real reply is returned, and
 * a transport failure throws once the retries are spent.
 *
 * The HTTP layer is mocked so each case states exactly what TronGrid replied.
 * The real retry helper runs with its waits skipped.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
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
         * Run the real retry helper with its waits removed, so the transport
         * retries are exercised without real backoff delays.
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

/** A well-formed transaction id; no case depends on its value. */
const TX_ID = 'a'.repeat(64);

/**
 * Build the error `post()` throws for a refused connection, why: a transport
 * failure carries no HTTP status, which is what makes the retry treat it as
 * retryable before it finally reaches the caller.
 *
 * @returns An error shaped like the one the HTTP client raises.
 */
function connectionRefused(): Error {
    return Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
}

describe('TronGridClient single-transaction lookups', () => {
    const post = httpClient.post as unknown as ReturnType<typeof vi.fn>;
    let client: TronGridClient;

    beforeEach(() => {
        vi.clearAllMocks();
        post.mockReset();
        client = TronGridClient.getInstance();
    });

    it('returns null for the empty object a node sends when it has no receipt', async () => {
        post.mockResolvedValue({ data: {} });

        expect(await client.getTransactionInfo(TX_ID)).toBeNull();
    });

    it('returns a receipt that carries its id', async () => {
        post.mockResolvedValue({ data: { id: TX_ID, blockNumber: 555, blockTimeStamp: 1_700_000_000_000, fee: 1100 } });

        expect(await client.getTransactionInfo(TX_ID)).toMatchObject({ id: TX_ID, blockNumber: 555 });
    });

    it('throws rather than returning null when the receipt request keeps failing', async () => {
        post.mockRejectedValue(connectionRefused());

        await expect(client.getTransactionInfo(TX_ID)).rejects.toThrow();
    });

    it('returns null for the empty object a node sends for an unknown transaction', async () => {
        post.mockResolvedValue({ data: {} });

        expect(await client.getTransactionById(TX_ID)).toBeNull();
    });

    it('throws rather than returning null when the transaction request keeps failing', async () => {
        post.mockRejectedValue(connectionRefused());

        await expect(client.getTransactionById(TX_ID)).rejects.toThrow();
    });

    /**
     * The transaction detail cache stores both replies as they arrive, so a
     * reply parsed with a plain JSON.parse would store a rounded TRC-10 or
     * exchange amount permanently.
     */
    it('asks for both replies with exact integers', async () => {
        post.mockResolvedValue({ data: {} });

        await client.getTransactionById(TX_ID);
        await client.getTransactionInfo(TX_ID);

        for (const call of post.mock.calls) {
            expect(call[2]).toMatchObject({ responseType: 'text' });
            expect(call[2].transformResponse).toHaveLength(1);
        }
        expect(post).toHaveBeenCalledTimes(2);
    });
});
