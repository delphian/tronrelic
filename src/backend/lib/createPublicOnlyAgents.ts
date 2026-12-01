/**
 * @file createPublicOnlyAgents.ts
 *
 * Node HTTP and HTTPS agents that refuse to connect to any non-public address,
 * for outbound requests whose URL a model, a user, or an outside party chose.
 * Such a URL can name a host that resolves to loopback, the Docker network, or
 * the cloud metadata service at 169.254.169.254, which is server-side request
 * forgery (SSRF).
 *
 * The check runs inside the agent, at connection time, rather than before the
 * request:
 *
 * - The address is checked in the same DNS lookup the socket connects with. A
 *   check made before the request and a second lookup made at connect time can
 *   get different answers from a hostile DNS server with a zero TTL (DNS
 *   rebinding).
 * - Node skips the lookup for an IP literal such as `https://127.0.0.1/`, so
 *   the agent also checks a literal host itself before connecting.
 * - Every redirect hop opens a new connection through the same agent, so a
 *   public URL that redirects to a private one is refused on that hop.
 */

import { Agent as HttpAgent } from 'node:http';
import { Agent as HttpsAgent } from 'node:https';
import { lookup as dnsLookup } from 'node:dns';
import type { LookupAddress, LookupAllOptions, LookupOptions } from 'node:dns';
import type { ClientRequestArgs } from 'node:http';
import { isIP, type LookupFunction } from 'node:net';
import type { Duplex } from 'node:stream';
import { isPrivateIp } from '@/types';

/** Error code carried by every refusal, so a caller can tell a refusal from a network failure. */
export const NON_PUBLIC_ADDRESS_ERROR_CODE = 'ERR_NON_PUBLIC_ADDRESS';

/**
 * The resolver the lookup wraps. Matches the `all: true` form of `dns.lookup`,
 * and is injectable so a test can return private answers without real DNS.
 */
export type IResolveAllAddresses = (
    hostname: string,
    options: LookupAllOptions,
    callback: (err: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void
) => void;

/** Callback an agent hands to `createConnection`, receiving the socket or the reason there is none. */
type IConnectionCallback = (err: Error | null, stream: Duplex) => void;

/** The pair of agents to pass to axios as `httpAgent` and `httpsAgent`. */
export interface IPublicOnlyAgents {
    httpAgent: HttpAgent;
    httpsAgent: HttpsAgent;
}

/**
 * Build the refusal error. The message starts with `refused:` because callers
 * such as the `tronrelic-fetch-url` tool pass a message with that prefix to the
 * model unchanged, so the model can see why the URL failed and pick another.
 *
 * @param message - The reason, already prefixed with `refused:`.
 * @returns An error carrying {@link NON_PUBLIC_ADDRESS_ERROR_CODE}.
 */
function nonPublicAddressError(message: string): NodeJS.ErrnoException {
    const error: NodeJS.ErrnoException = new Error(message);
    error.code = NON_PUBLIC_ADDRESS_ERROR_CODE;
    return error;
}

/**
 * Create a `lookup` function for a socket that fails when the host resolves to
 * any non-public address.
 *
 * Every resolved address is checked, not only the one the socket would use. A
 * host that answers with even one private address is treated as hostile,
 * because Node may try each address in turn when it races IPv4 against IPv6.
 * The function answers in whichever form Node asked for: one address, or the
 * whole list when `options.all` is set.
 *
 * @param resolveAll - The resolver to wrap. Production passes `dns.lookup`; a
 *        test passes a fake that returns chosen addresses.
 * @returns A function to use as the `lookup` option of a socket or agent.
 */
export function createPublicOnlyLookup(resolveAll: IResolveAllAddresses = dnsLookup): LookupFunction {
    /**
     * Resolve the host, refuse it when any address is private, and otherwise
     * answer in the form the socket requested.
     *
     * @param hostname - The host the socket is about to connect to.
     * @param options - Node's lookup options; `all` decides the answer's form.
     * @param callback - Node's lookup callback.
     */
    const lookup: LookupFunction = (hostname: string, options: LookupOptions, callback) => {
        resolveAll(hostname, { ...options, all: true }, (err, addresses) => {
            if (err) {
                callback(err, '');
            } else if (!addresses || addresses.length === 0) {
                callback(nonPublicAddressError(`refused: cannot resolve host ${hostname}`), '');
            } else {
                const blocked = addresses.find(entry => isPrivateIp(entry.address));
                if (blocked) {
                    callback(nonPublicAddressError(`refused: ${hostname} resolves to non-public address ${blocked.address}`), '');
                } else if (options.all) {
                    callback(null, addresses);
                } else {
                    callback(null, addresses[0].address, addresses[0].family);
                }
            }
        });
    };
    return lookup;
}

/**
 * Decide whether the agent may open a connection with these options, before
 * any socket exists. Node does not run `lookup` for an IP-literal host, so a
 * private literal has to be caught here. A Unix socket path is refused outright,
 * because it reaches a local service, such as the Docker socket, without any
 * address to check.
 *
 * @param options - The connection options the agent is about to use.
 * @returns The refusal, or null when the connection may go ahead.
 */
function refusalFor(options: ClientRequestArgs): Error | null {
    const host = String(options.host ?? options.hostname ?? '').replace(/^\[|\]$/g, '');
    let refusal: Error | null = null;
    if (options.socketPath) {
        refusal = nonPublicAddressError('refused: connections to a local socket path are not allowed');
    } else if (isIP(host) !== 0 && isPrivateIp(host)) {
        refusal = nonPublicAddressError(`refused: ${host} is a non-public address`);
    }
    return refusal;
}

/**
 * Open a connection through the agent's own `createConnection`, after the
 * literal-host check and with the public-only lookup forced on. The lookup is
 * set here rather than only in the agent's constructor options so that nothing
 * in a single request's options can replace it.
 *
 * @param options - The connection options the agent is about to use.
 * @param callback - The agent's callback, which receives a refusal as its error.
 * @param lookup - The public-only lookup to force onto the socket.
 * @param open - The parent class's `createConnection`, which opens the socket.
 * @returns The socket, or undefined when the connection was refused through the callback.
 */
function openGuardedConnection(
    options: ClientRequestArgs,
    callback: IConnectionCallback | undefined,
    lookup: LookupFunction,
    open: (options: ClientRequestArgs, callback?: IConnectionCallback) => Duplex | null | undefined
): Duplex | null | undefined {
    const refusal = refusalFor(options);
    let socket: Duplex | null | undefined;
    if (refusal) {
        callback?.(refusal, undefined as unknown as Duplex);
        socket = undefined;
    } else {
        socket = open({ ...options, lookup }, callback);
    }
    return socket;
}

/**
 * Create one HTTP agent and one HTTPS agent that connect only to public
 * addresses. Set both on a client: with only the HTTPS agent set, a redirect
 * from https to http would open its connection through Node's default agent,
 * which checks nothing.
 *
 * @param lookup - The lookup both agents force onto every socket. Defaults to
 *        {@link createPublicOnlyLookup} over real DNS; a test can pass one built
 *        on a fake resolver.
 * @returns The agents, shaped to spread straight into an axios config.
 */
export function createPublicOnlyAgents(lookup: LookupFunction = createPublicOnlyLookup()): IPublicOnlyAgents {
    /** An HTTP agent that checks the host before every connection it opens. */
    class PublicOnlyHttpAgent extends HttpAgent {
        /**
         * Open a socket only to a public address.
         *
         * @param options - The connection options for this socket.
         * @param callback - The agent's callback, which receives a refusal.
         * @returns The socket, or undefined when refused.
         */
        createConnection(options: ClientRequestArgs, callback?: IConnectionCallback): Duplex | null | undefined {
            return openGuardedConnection(options, callback, lookup, (opts, cb) => super.createConnection(opts, cb));
        }
    }

    /** An HTTPS agent that checks the host before every connection it opens. */
    class PublicOnlyHttpsAgent extends HttpsAgent {
        /**
         * Open a TLS socket only to a public address.
         *
         * @param options - The connection options for this socket.
         * @param callback - The agent's callback, which receives a refusal.
         * @returns The socket, or undefined when refused.
         */
        createConnection(options: ClientRequestArgs, callback?: IConnectionCallback): Duplex | null | undefined {
            return openGuardedConnection(options, callback, lookup, (opts, cb) => super.createConnection(opts, cb));
        }
    }

    return {
        httpAgent: new PublicOnlyHttpAgent(),
        httpsAgent: new PublicOnlyHttpsAgent()
    };
}
