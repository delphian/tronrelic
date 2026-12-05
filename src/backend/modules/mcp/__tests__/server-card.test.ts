/**
 * @fileoverview Tests for the MCP Server Card, the ARD manifest, and the server
 * identity both are built from.
 *
 * They pin the parts registries and clients check: the reverse-DNS name, the
 * 100-character description limit, the card's schema URL and remote, the ARD
 * entry's required members, the CORS headers a browser client needs, and the
 * ETag round trip.
 */

import { describe, it, expect, vi } from 'vitest';
import type { Request, Response } from 'express';
import { buildMcpServerIdentity } from '../services/buildMcpServerIdentity.js';
import { buildArdManifest, buildServerCard, createAiCatalogHandler, createArdManifestHandler, createServerCardHandler } from '../api/server-card.js';

const ENDPOINT_URL = 'https://tronrelic.com/mcp';

/**
 * A minimal Express response that records what the handler wrote.
 *
 * @returns The response and the recorded headers, status, and body.
 */
function recordingResponse(): { res: Response; headers: Record<string, string>; state: { status: number; body?: string; type?: string } } {
    const headers: Record<string, string> = {};
    const state: { status: number; body?: string; type?: string } = { status: 200 };
    const res = {
        set: vi.fn((name: string | Record<string, string>, value?: string) => {
            Object.assign(headers, typeof name === 'string' ? { [name]: value } : name);
            return res;
        }),
        status: vi.fn((code: number) => { state.status = code; return res; }),
        type: vi.fn((type: string) => { state.type = type; return res; }),
        send: vi.fn((body: string) => { state.body = body; return res; }),
        end: vi.fn(() => res)
    } as unknown as Response;
    return { res, headers, state };
}

/**
 * A minimal request with a method and optional headers.
 *
 * @param method - The HTTP method.
 * @param requestHeaders - Request headers, keyed by lower-case name.
 * @returns The request.
 */
function request(method: string, requestHeaders: Record<string, string> = {}): Request {
    return { method, get: (name: string) => requestHeaders[name.toLowerCase()] } as unknown as Request;
}

describe('buildMcpServerIdentity', () => {
    it('derives the reverse-DNS name and every URL from the origin, with a description the card accepts', () => {
        const identity = buildMcpServerIdentity('https://tronrelic.com/some/path');

        expect(identity.name).toBe('com.tronrelic/mcp');
        expect(identity.websiteUrl).toBe('https://tronrelic.com/p/mcp');
        expect(identity.siteUrl).toBe('https://tronrelic.com');
        expect(identity.icons[0].src).toBe('https://tronrelic.com/icon.png');
        expect(identity.termsUrl).toBe('https://tronrelic.com/terms');
        expect(identity.description.length).toBeLessThanOrEqual(100);
        expect(identity.name).toMatch(/^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/);
    });

    it('carries the two to five search queries the ARD specification asks for', () => {
        const { representativeQueries } = buildMcpServerIdentity('https://tronrelic.com');

        expect(representativeQueries.length).toBeGreaterThanOrEqual(2);
        expect(representativeQueries.length).toBeLessThanOrEqual(5);
        expect(representativeQueries.every(query => query.trim().length > 0)).toBe(true);
    });
});

describe('Server Card and ARD manifest', () => {
    const identity = buildMcpServerIdentity('https://tronrelic.com');

    it('names the schema, the identity, and one streamable-http remote at the endpoint URL', () => {
        const card = buildServerCard(identity, ENDPOINT_URL) as Record<string, any>;

        expect(card.$schema).toBe('https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json');
        expect(card).toMatchObject({ name: 'com.tronrelic/mcp', title: 'TronRelic', version: identity.version });
        expect(card.remotes).toEqual([expect.objectContaining({ type: 'streamable-http', url: ENDPOINT_URL })]);
        expect(card.remotes[0].supportedProtocolVersions[0]).toBe('2026-07-28');
        expect(card.tools).toBeUndefined();
    });

    /**
     * An ARD validator rejected the manifest when the entry had no
     * `displayName`, and warned that an entry without `representativeQueries`
     * cannot be found by search.
     */
    it('lists the card under a urn:air identifier with the members an ARD entry requires', () => {
        const manifest = buildArdManifest(identity, `${ENDPOINT_URL}/server-card`);

        expect(manifest).toEqual({
            specVersion: '1.0',
            entries: [{
                identifier: 'urn:air:tronrelic.com:mcp:server',
                displayName: 'TronRelic',
                type: 'application/mcp-server-card+json',
                url: `${ENDPOINT_URL}/server-card`,
                description: identity.description,
                representativeQueries: identity.representativeQueries
            }]
        });
    });

    it('serves one manifest at the ARD path as JSON and at the predecessor path as an AI Catalog', () => {
        const ard = recordingResponse();
        createArdManifestHandler(identity, `${ENDPOINT_URL}/server-card`)(request('GET'), ard.res);
        const catalog = recordingResponse();
        createAiCatalogHandler(identity, `${ENDPOINT_URL}/server-card`)(request('GET'), catalog.res);

        expect(ard.state.type).toBe('application/json');
        expect(catalog.state.type).toBe('application/ai-catalog+json');
        expect(ard.state.body).toBe(catalog.state.body);
        expect(ard.headers['Access-Control-Allow-Origin']).toBe('*');
    });

    it('serves the card to any origin with its media type, caching headers, and ETag', () => {
        const handler = createServerCardHandler(identity, ENDPOINT_URL);
        const { res, headers, state } = recordingResponse();

        handler(request('GET'), res);

        expect(headers['Access-Control-Allow-Origin']).toBe('*');
        expect(headers['Access-Control-Expose-Headers']).toBe('ETag');
        expect(headers['Cache-Control']).toBe('public, max-age=3600');
        expect(state.type).toBe('application/mcp-server-card+json');
        expect(JSON.parse(state.body!).name).toBe('com.tronrelic/mcp');
        expect(headers.ETag).toMatch(/^"[0-9a-f]{32}"$/);
    });

    it('answers a matching If-None-Match with 304, a preflight with 204, and another method with 405', () => {
        const handler = createServerCardHandler(identity, ENDPOINT_URL);
        const first = recordingResponse();
        handler(request('GET'), first.res);

        const repeat = recordingResponse();
        handler(request('GET', { 'if-none-match': first.headers.ETag }), repeat.res);
        const preflight = recordingResponse();
        handler(request('OPTIONS'), preflight.res);
        const post = recordingResponse();
        handler(request('POST'), post.res);

        expect(repeat.state.status).toBe(304);
        expect(repeat.state.body).toBeUndefined();
        expect(preflight.state.status).toBe(204);
        expect(post.state.status).toBe(405);
        expect(post.headers.Allow).toBe('GET, HEAD, OPTIONS');
    });
});
