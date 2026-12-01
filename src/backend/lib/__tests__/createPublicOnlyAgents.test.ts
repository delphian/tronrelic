/**
 * @fileoverview Unit tests for the public-only HTTP agents.
 *
 * These agents are what stop a model-chosen URL from reaching loopback, the
 * Docker network, or the cloud metadata service, so the tests pin each way a
 * private address can arrive: a hostname that resolves to one, a hostname that
 * resolves to a mix of public and private, an IP literal (which Node never
 * passes through `lookup`), and a Unix socket path. Every case is refused
 * before a real socket opens, so the tests need no network: the redirect cases
 * hand the first hop a stand-in socket that answers with a 302, because the
 * guard refuses every address a local test server could listen on.
 */

import { describe, it, expect } from 'vitest';
import axios from 'axios';
import type { LookupAddress, LookupOptions } from 'node:dns';
import { Duplex } from 'node:stream';
import {
    createPublicOnlyAgents,
    createPublicOnlyLookup,
    NON_PUBLIC_ADDRESS_ERROR_CODE,
    type IResolveAllAddresses
} from '../createPublicOnlyAgents.js';

/** Build a resolver that answers every hostname with the given addresses, so no test touches real DNS. */
function fakeResolver(addresses: LookupAddress[], err: NodeJS.ErrnoException | null = null): IResolveAllAddresses {
    return (_hostname, _options, callback) => callback(err, addresses);
}

/** Run a lookup and collect what it calls back with, so each test can assert on one settled value. */
function runLookup(resolver: IResolveAllAddresses, options: LookupOptions): Promise<{ err: NodeJS.ErrnoException | null; address: unknown; family?: number }> {
    const lookup = createPublicOnlyLookup(resolver);
    return new Promise(resolve => {
        lookup('example.test', options, (err, address, family) => resolve({ err, address, family }));
    });
}

/** Build an axios client on the guarded agents, resolving every hostname to the given addresses. */
function guardedClient(addresses: LookupAddress[]) {
    return axios.create({
        ...createPublicOnlyAgents(createPublicOnlyLookup(fakeResolver(addresses))),
        proxy: false,
        timeout: 2_000
    });
}

describe('createPublicOnlyLookup', () => {
    it('answers with the first address when the socket asks for one and every address is public', async () => {
        const outcome = await runLookup(fakeResolver([{ address: '93.184.216.34', family: 4 }, { address: '2606:2800:220:1::1', family: 6 }]), {});
        expect(outcome.err).toBeNull();
        expect(outcome.address).toBe('93.184.216.34');
        expect(outcome.family).toBe(4);
    });

    it('answers with every address when the socket asks for all of them', async () => {
        const addresses = [{ address: '93.184.216.34', family: 4 }, { address: '2606:2800:220:1::1', family: 6 }];
        const outcome = await runLookup(fakeResolver(addresses), { all: true });
        expect(outcome.err).toBeNull();
        expect(outcome.address).toEqual(addresses);
    });

    it('refuses a host when any one of its addresses is private', async () => {
        const outcome = await runLookup(fakeResolver([{ address: '93.184.216.34', family: 4 }, { address: '169.254.169.254', family: 4 }]), { all: true });
        expect(outcome.err?.code).toBe(NON_PUBLIC_ADDRESS_ERROR_CODE);
        expect(outcome.err?.message).toBe('refused: example.test resolves to non-public address 169.254.169.254');
    });

    it('refuses a host whose only answer wraps the metadata service in a NAT64 address', async () => {
        const outcome = await runLookup(fakeResolver([{ address: '64:ff9b::a9fe:a9fe', family: 6 }]), { all: true });
        expect(outcome.err?.code).toBe(NON_PUBLIC_ADDRESS_ERROR_CODE);
        expect(outcome.err?.message).toBe('refused: example.test resolves to non-public address 64:ff9b::a9fe:a9fe');
    });

    it('refuses a host that resolves to no addresses at all', async () => {
        const outcome = await runLookup(fakeResolver([]), {});
        expect(outcome.err?.code).toBe(NON_PUBLIC_ADDRESS_ERROR_CODE);
    });

    it('passes a resolver failure through unchanged', async () => {
        const failure: NodeJS.ErrnoException = Object.assign(new Error('getaddrinfo ENOTFOUND example.test'), { code: 'ENOTFOUND' });
        const outcome = await runLookup(fakeResolver([], failure), {});
        expect(outcome.err).toBe(failure);
    });
});

describe('createPublicOnlyAgents', () => {
    it('refuses an https request whose hostname resolves to a private address', async () => {
        const client = guardedClient([{ address: '10.0.0.5', family: 4 }]);
        await expect(client.get('https://internal.example.test/', { maxRedirects: 0 }))
            .rejects.toThrow('refused: internal.example.test resolves to non-public address 10.0.0.5');
    });

    it('refuses an http request whose hostname resolves to a private address', async () => {
        const client = guardedClient([{ address: '127.0.0.1', family: 4 }]);
        await expect(client.get('http://internal.example.test/', { maxRedirects: 0 }))
            .rejects.toThrow('refused: internal.example.test resolves to non-public address 127.0.0.1');
    });

    it('refuses on the redirect-following transport, which axios uses whenever redirects are allowed', async () => {
        const client = guardedClient([{ address: '192.168.1.10', family: 4 }]);
        await expect(client.get('http://internal.example.test/'))
            .rejects.toThrow('refused: internal.example.test resolves to non-public address 192.168.1.10');
    });

    /**
     * Answer a request with a 302 over a stand-in socket, so a test can give a
     * request a public first hop without a network or a local server: the guard
     * refuses every address a local server could listen on, which is why the
     * first hop is stubbed rather than served. Node's HTTP client reads the
     * response from whatever duplex the agent returns, and the `setTimeout`,
     * `setNoDelay`, `setKeepAlive`, `ref`, and `unref` stubs are the socket
     * methods a keep-alive agent calls on a connection it owns.
     *
     * @param location - The `Location` the first hop sends the client to, which
     *        is the address whose connection the test expects to be refused.
     * @returns A duplex that answers the written request with the redirect.
     */
    function redirectingSocket(location: string): Duplex {
        const response = `HTTP/1.1 302 Found\r\nLocation: ${location}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`;
        let answered = false;
        const socket = new Duplex({
            /** Nothing is produced on demand, because the response is pushed once the request is written. */
            read() {},
            /** Answer the first write, which is the request itself, with the redirect and then end the socket. */
            write(_chunk, _encoding, done) {
                if (!answered) {
                    answered = true;
                    setImmediate(() => {
                        socket.push(response);
                        socket.push(null);
                    });
                }
                done();
            }
        });
        return Object.assign(socket, {
            setTimeout: () => socket,
            setNoDelay: () => socket,
            setKeepAlive: () => socket,
            ref: () => socket,
            unref: () => socket
        });
    }

    /**
     * Build a client whose first hop is a controlled public response redirecting
     * to `location`, recording which agent each hop is opened through. The
     * recorded hosts are what prove the guard still applies after the first
     * connection, and that an https-to-http redirect switches to the guarded
     * http agent rather than Node's unguarded global one.
     *
     * @param location - The `Location` the first hop redirects to.
     * @param addresses - What the guarded lookup resolves every hostname to,
     *        which is how a redirect to a private host is simulated.
     * @returns The client plus the hosts each agent was asked to connect to.
     */
    function redirectProbe(location: string, addresses: LookupAddress[]) {
        const agents = createPublicOnlyAgents(createPublicOnlyLookup(fakeResolver(addresses)));
        const httpHosts: string[] = [];
        const httpsHosts: string[] = [];
        const openGuarded = agents.httpAgent.createConnection.bind(agents.httpAgent);
        agents.httpAgent.createConnection = (options, callback) => {
            httpHosts.push(String(options.host));
            return openGuarded(options, callback);
        };
        agents.httpsAgent.createConnection = options => {
            httpsHosts.push(String(options.host));
            return redirectingSocket(location);
        };
        return {
            client: axios.create({ ...agents, proxy: false, timeout: 2_000 }),
            httpHosts,
            httpsHosts
        };
    }

    it('refuses the hop after a public response redirects to a host that resolves to a private address', async () => {
        const probe = redirectProbe('http://internal.example.test/', [{ address: '192.168.1.10', family: 4 }]);
        await expect(probe.client.get('https://public.example.test/'))
            .rejects.toThrow('refused: internal.example.test resolves to non-public address 192.168.1.10');
        expect(probe.httpsHosts).toEqual(['public.example.test']);
        expect(probe.httpHosts).toEqual(['internal.example.test']);
    });

    it('refuses the hop after a public response redirects to the metadata service as an IP literal', async () => {
        const probe = redirectProbe('http://169.254.169.254/latest/meta-data/', [{ address: '93.184.216.34', family: 4 }]);
        await expect(probe.client.get('https://public.example.test/'))
            .rejects.toThrow('refused: 169.254.169.254 is a non-public address');
        expect(probe.httpHosts).toEqual(['169.254.169.254']);
    });

    it('refuses a private IP literal, which Node connects to without calling lookup', async () => {
        const client = guardedClient([{ address: '93.184.216.34', family: 4 }]);
        await expect(client.get('http://127.0.0.1:1/', { maxRedirects: 0 }))
            .rejects.toThrow('refused: 127.0.0.1 is a non-public address');
        await expect(client.get('https://[::1]:1/', { maxRedirects: 0 }))
            .rejects.toThrow('refused: ::1 is a non-public address');
        await expect(client.get('https://[fec0::1]:1/', { maxRedirects: 0 }))
            .rejects.toThrow('refused: fec0::1 is a non-public address');
    });

    it('refuses a request sent to a Unix socket path', async () => {
        const client = guardedClient([{ address: '93.184.216.34', family: 4 }]);
        await expect(client.get('http://localhost/containers/json', { socketPath: '/var/run/docker.sock', maxRedirects: 0 }))
            .rejects.toThrow('refused: connections to a local socket path are not allowed');
    });
});
