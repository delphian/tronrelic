/**
 * @fileoverview The one list of visitor headers the frontend forwards to the
 * backend on a server-to-server call made for a visitor.
 *
 * The frontend reaches the backend over the Docker network, so a call made
 * while handling a page request arrives without the browser's headers. The
 * middleware's bootstrap call, a plugin page's server data fetchers, and the
 * widget fetch all need the backend to see the visitor's address, location,
 * and browser, so they share this list rather than each keeping its own.
 *
 * - The Cloudflare headers are unverified when a client reaches the origin
 *   directly. The backend trusts a location header only alongside `cf-ray`,
 *   and the origin firewall allow-listing Cloudflare's ranges is the real
 *   boundary.
 * - Cookies are never forwarded, so the result is safe to send to another
 *   origin.
 * - Safe for the Edge runtime: no Node-only APIs.
 */

import { REGION_HEADER } from '@/types';
import { resolveVisitorForwardedFor } from './resolveVisitorForwardedFor';

/**
 * Inbound headers forwarded verbatim when present. The order follows the
 * columns of the traffic module's `traffic_events` table, which records most
 * of them from the bootstrap call.
 */
export const VISITOR_REQUEST_HEADERS = [
    'user-agent',
    'referer',
    'accept-language',
    'sec-ch-ua',
    'sec-ch-ua-mobile',
    'sec-ch-ua-platform',
    'sec-fetch-dest',
    'sec-fetch-mode',
    'sec-fetch-site',
    // Marks a request that came through the Cloudflare proxy.
    'cf-ray',
    // The visitor's country, or XX (unknown) or T1 (Tor).
    'cf-ipcountry',
    // The client address the backend's getClientIP prefers over req.ip.
    'cf-connecting-ip',
    // The autonomous system number, set by a Cloudflare Transform Rule.
    // Mirror of ASN_HEADER in the traffic module's traffic.service.ts; keep
    // the two names in sync.
    'x-client-asn',
    // The first-level region (ip.src.region_code), set by a Transform Rule.
    REGION_HEADER
] as const;

/**
 * Copy the visitor headers from an inbound request, so a backend call made
 * on the visitor's behalf carries them.
 *
 * Adds `x-forwarded-for` from the inbound address chain, so the backend
 * resolves `req.ip` to the visitor rather than to this container.
 *
 * @param source - The inbound request's headers: `NextRequest.headers` in the
 *   middleware, or the result of `headers()` in a server component. Only
 *   `get` is used, so either works.
 * @returns A plain header object holding only the headers that were present.
 */
export function pickVisitorHeaders(source: Pick<Headers, 'get'>): Record<string, string> {
    const picked: Record<string, string> = {};
    for (const name of VISITOR_REQUEST_HEADERS) {
        const value = source.get(name);
        if (value) {
            picked[name] = value;
        }
    }
    const forwardedFor = resolveVisitorForwardedFor(source);
    if (forwardedFor) {
        picked['x-forwarded-for'] = forwardedFor;
    }
    return picked;
}
