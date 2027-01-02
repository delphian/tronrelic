/**
 * Tests for `withRequestTimeout`, the limit on every read a plugin makes
 * through `context.api.get`.
 *
 * A read that never settles stops a plugin page's live updates until the page
 * is reloaded, so the case that matters most is a request that hangs, before
 * or after its headers arrive.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withRequestTimeout } from '../withRequestTimeout';

const LIMIT_MS = 90_000;

/**
 * Stand in for a `fetch` or body read that never answers, which rejects only
 * when its signal is aborted, as the browser's does.
 *
 * @param signal - The signal the code under test passes to its request.
 * @returns A promise that stays pending until the signal aborts.
 */
function hang(signal: AbortSignal): Promise<never> {
    return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
    });
}

describe('withRequestTimeout', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('rejects with a readable message once a hanging request passes the limit', async () => {
        const settled = vi.fn();
        const request = withRequestTimeout(LIMIT_MS, hang).catch((error: Error) => settled(error.message));

        await vi.advanceTimersByTimeAsync(LIMIT_MS - 1);
        expect(settled).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(1);
        await request;
        expect(settled).toHaveBeenCalledWith('API request failed: no answer within 90 seconds');
    });

    it('covers a body that stalls after the response has started', async () => {
        const request = withRequestTimeout(LIMIT_MS, async signal => {
            await Promise.resolve('headers');
            return hang(signal);
        });
        const expectation = expect(request).rejects.toThrow('no answer within 90 seconds');

        await vi.advanceTimersByTimeAsync(LIMIT_MS);
        await expectation;
    });

    it('returns the answer and clears its timer', async () => {
        await expect(withRequestTimeout(LIMIT_MS, async () => 'body')).resolves.toBe('body');
        expect(vi.getTimerCount()).toBe(0);
    });

    it('passes on an error that came before the limit, and clears its timer', async () => {
        const failure = new Error('API request failed: Not Found');

        await expect(withRequestTimeout(LIMIT_MS, () => Promise.reject(failure))).rejects.toBe(failure);
        expect(vi.getTimerCount()).toBe(0);
    });
});
