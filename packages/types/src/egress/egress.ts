/**
 * @file egress.ts
 *
 * Shared egress / SSRF guard for tools and services that accept a model- or
 * user-supplied URL. A URL the platform (or an upstream like Telegram) fetches
 * server-side is both an exfiltration vector and an SSRF risk: a secret in the
 * query string leaks to whatever host the URL names, and a private-range target
 * can reach internal infrastructure (cloud metadata endpoints, loopback
 * services, internal APIs).
 *
 * Promoted out of trp-x-poster so every URL-fetching tool (x-poster,
 * telegram-bot, and any future one) shares one implementation instead of
 * re-deriving the fiddly private-range tables. Kept pure — no `node:dns` /
 * `node:net` — so it stays browser-safe for the isomorphic types package.
 * Callers that can resolve DNS (e.g. before fetching bytes themselves) run the
 * lookup and pass each resolved address through {@link isPrivateIp}; this guard
 * covers the scheme, the special-hostname, and the IP-literal cases that need no
 * resolution.
 */

/** Outcome of {@link assertPublicHttpUrl}: the parsed URL, or a correctable reason. */
export type IEgressCheckResult =
    | { ok: true; url: URL }
    | { ok: false; error: string };

/** Options for {@link assertPublicHttpUrl}. */
export interface IEgressCheckOptions {
    /**
     * Permit `http:` in addition to `https:`. Defaults to false — https only,
     * the safer default for a server-side fetch. Enable only when a legitimate
     * source serves plaintext http.
     */
    allowHttp?: boolean;
}

/**
 * IPv6 prefixes that carry a 32-bit IPv4 destination in their trailing two
 * groups, so the real target of a connection is the embedded IPv4 address and
 * not the IPv6 wrapper. Each one is decoded before the address is classified,
 * or a private IPv4 target tunnels through the IPv6 representation.
 *
 * - `::ffff:0:0/96` is IPv4-mapped (RFC 4291), the form a dual-stack socket uses.
 * - `64:ff9b::/96` is the NAT64 well-known prefix (RFC 6052). A DNS64 resolver
 *   on an IPv6-only host answers with an address in it for every IPv4-only
 *   destination, so these are decoded rather than refused outright; refusing the
 *   whole prefix would stop such a deployment reaching any public IPv4 host.
 *
 * Both appear in a compressed and an uncompressed form, because the producer
 * may be `URL` or the operating system's resolver.
 */
const IPV4_EMBEDDING_PREFIXES = [
    '::ffff:',
    '0:0:0:0:0:ffff:',
    '64:ff9b::',
    '64:ff9b:0:0:0:0:'
];

/**
 * Extract the embedded IPv4 from an IPv6 literal in one of
 * {@link IPV4_EMBEDDING_PREFIXES} and return it as a dotted-quad, or null when
 * `addr` carries none. Handles both the dotted form (`::ffff:127.0.0.1`) and the
 * form `URL` normalizes to — the hex tail (`::ffff:7f00:1`) — so a private IPv4
 * target cannot tunnel through the IPv6 representation past {@link isPrivateIp}.
 *
 * @param addr - A lowercased, bracket-stripped address literal.
 * @returns The embedded IPv4 dotted-quad, or null.
 */
function embeddedIpv4(addr: string): string | null {
    const prefix = IPV4_EMBEDDING_PREFIXES.find(candidate => addr.startsWith(candidate)) ?? null;
    let result: string | null = null;
    if (prefix !== null) {
        const tail = addr.slice(prefix.length);
        if (/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(tail)) {
            result = tail;
        } else {
            const groups = tail.split(':');
            if (groups.length >= 1 && groups.length <= 2 && groups.every(g => /^[0-9a-f]{1,4}$/.test(g))) {
                const value = groups.length === 2
                    ? ((parseInt(groups[0], 16) << 16) | parseInt(groups[1], 16))
                    : parseInt(groups[0], 16);
                result = [
                    (value >>> 24) & 0xff,
                    (value >>> 16) & 0xff,
                    (value >>> 8) & 0xff,
                    value & 0xff
                ].join('.');
            }
        }
    }
    return result;
}

/**
 * Whether an IPv6 literal is anything other than a globally routable
 * destination. Decided by allowing only 2000::/3, the single block IANA
 * allocates global unicast addresses from, because listing the non-public
 * blocks instead let the deprecated site-local fec0::/10, the reserved fe00::/9,
 * multicast ff00::/8, the deprecated IPv4-compatible ::/96 form, the
 * IPv4-translated ::ffff:0:0/96 block, the discard prefix, and the NAT64
 * local-use prefix all through: the reserved space is far larger than the
 * routable space and it keeps growing.
 *
 * Three blocks inside 2000::/3 are refused as well. 2001:db8::/32 is
 * documentation. 6to4 (2002::/16, deprecated by RFC 7526) and Teredo
 * (2001:0::/32) each embed a caller-chosen IPv4 address that a host with the
 * matching tunnel interface routes to, the same bypass the embedded-IPv4 decode
 * closes, in a form where the embedded address is not in the trailing groups.
 *
 * An unparseable leading group is treated as non-public, so a malformed value
 * fails closed rather than reaching a socket.
 *
 * @param addr - A lowercased, bracket-stripped address containing a colon.
 * @returns True when the address must not be a fetch target.
 */
function isNonPublicIpv6(addr: string): boolean {
    const firstGroup = addr.split(':')[0];
    const leading = /^[0-9a-f]{1,4}$/.test(firstGroup) ? parseInt(firstGroup, 16) : 0;
    const result =
        leading < 0x2000 || leading > 0x3fff
        || addr.startsWith('2001:db8:') || addr.startsWith('2001:0db8:')
        || /^2001:0*:/.test(addr)
        || addr.startsWith('2002:');
    return result;
}

/**
 * Whether an IP address literal belongs to a private, loopback, link-local, or
 * other non-public range — the set an SSRF guard must reject.
 *
 * Covers IPv4 (0/8, 10/8, 100.64/10 CGNAT, 127/8, 169.254/16 link-local,
 * 172.16/12, 192.168/16) plus the IANA special-purpose blocks that are not
 * publicly routable and so must not be a fetch target (192.0.0.0/24 protocol
 * assignments, 192.0.2.0/24 / 198.51.100.0/24 / 203.0.113.0/24 RFC5737
 * documentation, 198.18.0.0/15 benchmarking, 224.0.0.0/4 multicast, and
 * 240.0.0.0/4 reserved / limited broadcast). IPv6 is decided by
 * {@link isNonPublicIpv6}. An IPv6 literal that embeds an IPv4 destination is
 * decoded first and judged on that address, closing the tunnelled-IPv4 bypass
 * for both the mapped and the NAT64 forms.
 *
 * A value with no colon that is not a dotted-quad returns false, so a hostname
 * passed here by mistake is not reported as private — gate hostname inputs
 * through {@link assertPublicHttpUrl} plus DNS resolution, not this function.
 * Anything containing a colon is judged as IPv6 and so fails closed.
 *
 * @param ip - An IP address literal (IPv4 dotted-quad or IPv6), case-insensitive.
 * @returns True when the address is in a non-public range.
 */
export function isPrivateIp(ip: string): boolean {
    const normalized = ip.trim().toLowerCase().replace(/^\[|\]$/g, '');
    const addr = embeddedIpv4(normalized) ?? normalized;
    let result = false;

    if (addr.includes(':')) {
        result = isNonPublicIpv6(addr);
    } else {
        const parts = addr.split('.');
        if (parts.length === 4 && parts.every(part => /^\d{1,3}$/.test(part))) {
            const a = Number(parts[0]);
            const b = Number(parts[1]);
            const c = Number(parts[2]);
            result =
                a === 0 || a === 10 || a === 127
                || (a === 100 && b >= 64 && b <= 127)
                || (a === 169 && b === 254)
                || (a === 172 && b >= 16 && b <= 31)
                || (a === 192 && b === 168)
                // IETF protocol assignments (192.0.0.0/24) + RFC5737 TEST-NET-1 (192.0.2.0/24).
                || (a === 192 && b === 0 && (c === 0 || c === 2))
                // Benchmarking (198.18.0.0/15) + RFC5737 TEST-NET-2 (198.51.100.0/24).
                || (a === 198 && (b === 18 || b === 19))
                || (a === 198 && b === 51 && c === 100)
                // RFC5737 TEST-NET-3 (203.0.113.0/24).
                || (a === 203 && b === 0 && c === 113)
                // Multicast (224.0.0.0/4) + reserved / limited broadcast (240.0.0.0/4–255.255.255.255).
                || a >= 224;
        }
    }
    return result;
}

/**
 * Validate that a model- or user-supplied URL is a safe public-fetch target:
 * an http(s) URL whose host is neither a special internal name nor a
 * private-range IP literal. This is the resolution-free half of an SSRF guard —
 * it cannot catch a public hostname that *resolves* to a private address, so a
 * caller that fetches the bytes itself should still resolve the host and run
 * each address through {@link isPrivateIp}.
 *
 * Public IP literals (v4 and v6) are permitted; bare single-label hostnames are
 * rejected because a legitimate public host is always fully qualified.
 *
 * @param raw - The candidate URL string.
 * @param options - Scheme options; https-only by default.
 * @returns `{ ok: true, url }` with the parsed URL, or `{ ok: false, error }`
 *          carrying a reason the model can correct from.
 */
export function assertPublicHttpUrl(raw: string, options: IEgressCheckOptions = {}): IEgressCheckResult {
    let url: URL | null = null;
    try {
        url = new URL(raw);
    } catch {
        url = null;
    }

    let result: IEgressCheckResult;
    if (!url) {
        result = { ok: false, error: 'URL must be a valid absolute URL.' };
    } else if (url.protocol !== 'https:' && !(options.allowHttp === true && url.protocol === 'http:')) {
        result = { ok: false, error: options.allowHttp ? 'URL must use http or https.' : 'URL must use https.' };
    } else {
        const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
        const isIpLiteral = host.includes(':') || /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);

        if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
            result = { ok: false, error: 'URL host is not a permitted public host.' };
        } else if (isIpLiteral) {
            result = isPrivateIp(host)
                ? { ok: false, error: 'URL resolves to a non-public address.' }
                : { ok: true, url };
        } else if (!host.includes('.')) {
            result = { ok: false, error: 'URL host must be a fully-qualified public hostname.' };
        } else {
            result = { ok: true, url };
        }
    }
    return result;
}
