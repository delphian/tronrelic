/**
 * @fileoverview Unit tests for the public-only HTTP agents.
 *
 * These agents are what stop a model-chosen URL from reaching loopback, the
 * Docker network, or the cloud metadata service, so the tests pin each way a
 * private address can arrive: a hostname that resolves to one, a hostname that
 * resolves to a mix of public and private, an IP literal (which Node never
 * passes through `lookup`), and a Unix socket path. Every case is refused
 * before a socket opens, so the tests need no network.
 */

import { describe, it, expect } from 'vitest';
import axios from 'axios';
import type { LookupAddress, LookupOptions } from 'node:dns';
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

    it('still refuses when axios follows redirects, because follow-redirects opens each hop through the same agents', async () => {
        const client = guardedClient([{ address: '192.168.1.10', family: 4 }]);
        await expect(client.get('http://internal.example.test/'))
            .rejects.toThrow('refused: internal.example.test resolves to non-public address 192.168.1.10');
    });

    it('refuses a private IP literal, which Node connects to without calling lookup', async () => {
        const client = guardedClient([{ address: '93.184.216.34', family: 4 }]);
        await expect(client.get('http://127.0.0.1:1/', { maxRedirects: 0 }))
            .rejects.toThrow('refused: 127.0.0.1 is a non-public address');
        await expect(client.get('https://[::1]:1/', { maxRedirects: 0 }))
            .rejects.toThrow('refused: ::1 is a non-public address');
    });

    it('refuses a request sent to a Unix socket path', async () => {
        const client = guardedClient([{ address: '93.184.216.34', family: 4 }]);
        await expect(client.get('http://localhost/containers/json', { socketPath: '/var/run/docker.sock', maxRedirects: 0 }))
            .rejects.toThrow('refused: connections to a local socket path are not allowed');
    });
});
