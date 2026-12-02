/**
 * @fileoverview Name of the request header that carries the visitor's
 * first-level region, such as a state or province.
 *
 * Cloudflare sends the country in `cf-ipcountry` on every plan, but sends no
 * region header unless the zone asks for one. A zone Transform Rule sets this
 * header to `ip.src.region_code`, which Cloudflare fills with the region part
 * of an ISO 3166-2 code (`TX`, or `43` for Crimea). The name cannot start with
 * `cf-` or `x-cf-`, because Cloudflare refuses rules that write under its own
 * prefixes. It lives here so the Next.js middleware, which forwards it, and
 * the backend, which reads it, spell it the same way.
 */

/** Request header holding Cloudflare's `ip.src.region_code` for the visitor. */
export const REGION_HEADER = 'x-client-region';
