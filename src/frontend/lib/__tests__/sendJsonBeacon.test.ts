/**
 * Tests for `sendJsonBeacon`, the helper every analytics beacon goes through,
 * core's own and plugins' through `context.api.beacon`.
 *
 * The helper exists to deliver an event while the page is going away, so the
 * cases that matter are the ones where the first delivery path is unavailable:
 * no `sendBeacon`, a `sendBeacon` that returns false, and one that throws. Each
 * must fall back to a `keepalive` fetch rather than drop the event, and none
 * may throw into the click or navigation that triggered it.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { sendJsonBeacon } from '../sendJsonBeacon';

const ENDPOINT = 'https://example.test/api/plugins/demo/clicks';
const PAYLOAD = { trackingCode: 'abc', placement: 'promotion-bar' };

/**
 * Replace `fetch` with a spy that resolves, so a fallback can be observed
 * without a network.
 *
 * @returns The spy, to assert how the fallback was called.
 */
function stubFetch(): ReturnType<typeof vi.fn> {
    const fetchSpy = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchSpy);
    return fetchSpy;
}

describe('sendJsonBeacon', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('queues the body with sendBeacon as JSON and does not fetch when the browser accepts it', async () => {
        const sendBeacon = vi.fn().mockReturnValue(true);
        vi.stubGlobal('navigator', { sendBeacon });
        const fetchSpy = stubFetch();

        sendJsonBeacon(ENDPOINT, PAYLOAD);

        expect(sendBeacon).toHaveBeenCalledTimes(1);
        const [url, blob] = sendBeacon.mock.calls[0] as [string, Blob];
        expect(url).toBe(ENDPOINT);
        expect(blob.type).toBe('application/json');
        expect(JSON.parse(await blob.text())).toEqual(PAYLOAD);
        expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('falls back to a keepalive fetch when sendBeacon refuses the request', () => {
        vi.stubGlobal('navigator', { sendBeacon: vi.fn().mockReturnValue(false) });
        const fetchSpy = stubFetch();

        sendJsonBeacon(ENDPOINT, PAYLOAD);

        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(fetchSpy).toHaveBeenCalledWith(ENDPOINT, expect.objectContaining({
            method: 'POST',
            body: JSON.stringify(PAYLOAD),
            credentials: 'include',
            keepalive: true
        }));
    });

    it('falls back to a keepalive fetch when sendBeacon throws on the JSON Blob', () => {
        // A browser can refuse a non-safelisted Blob type by throwing; that
        // must not end the attempt before the fallback runs.
        vi.stubGlobal('navigator', {
            sendBeacon: vi.fn(() => {
                throw new TypeError('sendBeacon() with a non-safelisted Blob type is disallowed');
            })
        });
        const fetchSpy = stubFetch();

        expect(() => sendJsonBeacon(ENDPOINT, PAYLOAD)).not.toThrow();
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(fetchSpy).toHaveBeenCalledWith(ENDPOINT, expect.objectContaining({ keepalive: true }));
    });

    it('falls back to a keepalive fetch when the browser has no sendBeacon', () => {
        vi.stubGlobal('navigator', {});
        const fetchSpy = stubFetch();

        sendJsonBeacon(ENDPOINT, PAYLOAD);

        expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it('never throws when the fallback fetch rejects', async () => {
        vi.stubGlobal('navigator', {});
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));

        expect(() => sendJsonBeacon(ENDPOINT, PAYLOAD)).not.toThrow();
        // Let the rejected promise settle so an unhandled rejection would surface.
        await Promise.resolve();
    });
});
