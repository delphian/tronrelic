/**
 * @fileoverview Puts a time limit on one browser request.
 *
 * `fetch` has no limit of its own, so a request whose connection dies without
 * an error can stay pending for the life of the page. A caller that waits for
 * one refresh to finish before starting the next then never refreshes again.
 *
 * The limit uses `AbortController` and a timer rather than
 * `AbortSignal.timeout`, which browsers from before 2022 do not have. Calling
 * it there would throw and fail every request.
 *
 * @module lib/withRequestTimeout
 */

/**
 * Run a request and give up on it once the limit passes.
 *
 * The timer runs until `send` settles, so `send` must also read the response
 * body, which can stall after the headers have arrived.
 *
 * @param timeoutMs - How long the whole request may take, in milliseconds.
 * @param send - Makes the request and reads its body. It must pass the signal
 *   to `fetch`, because aborting the signal is what ends the request.
 * @returns What `send` returned. Rejects with a readable message when the
 *   limit passed, and with `send`'s own error when it failed sooner.
 */
export async function withRequestTimeout<T>(
    timeoutMs: number,
    send: (signal: AbortSignal) => Promise<T>
): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
        return await send(controller.signal);
    } catch (error) {
        // Only the timer aborts this signal, so an aborted signal means the limit passed.
        throw controller.signal.aborted
            ? new Error(`API request failed: no answer within ${timeoutMs / 1000} seconds`)
            : error;
    } finally {
        clearTimeout(timer);
    }
}
