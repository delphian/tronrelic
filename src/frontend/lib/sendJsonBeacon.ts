/**
 * @fileoverview Fire-and-forget JSON post that survives the page unloading.
 *
 * Analytics beacons are often sent at the moment the browser is leaving the
 * page: a page-view beacon fired as a tab closes, or a language switcher click
 * whose link starts a full page load. An ordinary `fetch` is cancelled when the
 * page unloads, so the event is lost. `navigator.sendBeacon` hands the request
 * to the browser to finish on its own, and a `keepalive` fetch does the same
 * where `sendBeacon` is missing or refuses the payload. Keeping both paths in
 * one helper means every beacon gets the same delivery guarantee. Core's own
 * beacons call it directly, and plugins reach it through `context.api.beacon`.
 *
 * @module lib/sendJsonBeacon
 */

/**
 * Hand a JSON body to `navigator.sendBeacon`, reporting whether the browser
 * accepted it.
 *
 * The Blob carries the JSON content type so the backend's body parser reads
 * it; `sendBeacon` would otherwise send text/plain. A browser can refuse that
 * Blob by throwing rather than by returning false, because `application/json`
 * is not one of the content types it lets a beacon send freely, so a throw is
 * treated as a refusal. Otherwise it would end the caller's attempt before
 * the `keepalive` fallback ran, and the event would be lost.
 *
 * @param url - Absolute endpoint URL.
 * @param body - The JSON text to send.
 * @returns True when the browser queued the beacon, false when it has no
 *   `sendBeacon` or refused the request, so the caller falls back to fetch.
 */
function queueBeacon(url: string, body: string): boolean {
    let queued = false;
    try {
        queued = typeof navigator !== 'undefined'
            && typeof navigator.sendBeacon === 'function'
            && navigator.sendBeacon(url, new Blob([body], { type: 'application/json' }));
    } catch {
        queued = false;
    }
    return queued;
}

/**
 * Post a JSON body to a same-origin endpoint without waiting for, or
 * reporting, the result.
 *
 * The request is same-origin, so the browser attaches the visitor's cookies
 * on either path and the backend can resolve the analytics cookie and session
 * itself. Any failure is swallowed, because analytics must never interfere
 * with what the visitor is doing.
 *
 * @param url - Absolute endpoint URL, built by the caller from `getRuntimeConfig().apiUrl`.
 * @param payload - Value serialised as the JSON body.
 * @returns Nothing; delivery is best-effort.
 */
export function sendJsonBeacon(url: string, payload: unknown): void {
    try {
        const body = JSON.stringify(payload);
        const queued = queueBeacon(url, body);

        if (!queued) {
            void fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body,
                credentials: 'include',
                keepalive: true
            }).catch(() => {
                /* analytics is best-effort — never surface a network error */
            });
        }
    } catch {
        /* never throw into the caller's interaction */
    }

    return;
}
