/**
 * @fileoverview The MCP Server Card and the site's ARD manifest.
 *
 * A Server Card (MCP extension SEP-2127, final October 2026) is a static JSON
 * document a client or registry reads before connecting: who runs the server,
 * where it lives, and which protocol versions it speaks. The Agentic Resource
 * Discovery (ARD) manifest lists the card, so a crawler that knows only the
 * domain can find it.
 *
 * - Card: media type `application/mcp-server-card+json`. CORS `*` for `GET`,
 *   request headers `Content-Type, If-None-Match`, exposed `ETag` (required);
 *   `Cache-Control: public, max-age=3600` and `304` on a matching ETag
 *   (recommended). Tools are not listed; clients read them with `tools/list`.
 * - ARD v0.91 (Proposal, August 2026): manifest at `/.well-known/ard.json`, an
 *   `entries` array. Each entry needs `identifier` (`urn:air:…`), `displayName`,
 *   `type`, and exactly one of `url` or `data`; `representativeQueries` should
 *   hold 2–5 questions. The spec names no media type for the manifest.
 * - `/.well-known/ai-catalog.json` is ARD's predecessor path, served the same
 *   document under `application/ai-catalog+json`.
 */

import { createHash } from 'node:crypto';
import type { Request, Response } from 'express';
import { SUPPORTED_PROTOCOL_VERSIONS as SDK_LEGACY_PROTOCOL_VERSIONS } from '@modelcontextprotocol/server';
import type { IMcpServerIdentity } from '../services/IMcpServerIdentity.js';

/** Schema URL every Server Card must name. */
const SERVER_CARD_SCHEMA = 'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json';

/** Media type of a Server Card. */
const SERVER_CARD_MEDIA_TYPE = 'application/mcp-server-card+json';

/** Media type of the ARD manifest. The ARD specification names none, so the generic JSON type is served. */
const ARD_MANIFEST_MEDIA_TYPE = 'application/json';

/** Media type the predecessor AI Catalog path was published under, kept for crawlers that check it. */
const AI_CATALOG_MEDIA_TYPE = 'application/ai-catalog+json';

/**
 * Protocol versions the public endpoint answers. The SDK serves the stateless
 * 2026-07-28 revision natively and older revisions through its legacy path.
 * Its exported list names only the older ones, so the modern revision is
 * written here and the rest come from the SDK, which keeps the card in step
 * with an SDK upgrade.
 */
const SUPPORTED_PROTOCOL_VERSIONS = ['2026-07-28', ...SDK_LEGACY_PROTOCOL_VERSIONS];

/** Methods a discovery document answers. Anything else is refused with 405. */
const ALLOWED_METHODS = 'GET, HEAD, OPTIONS';

/** A JSON document with the headers it is served under. */
interface IDiscoveryDocument {
    /** The serialized body, built once. */
    body: string;

    /** Strong validator over the body, for `If-None-Match`. */
    etag: string;

    /** The document's media type. */
    mediaType: string;
}

/**
 * Serialize a document once and compute its ETag, because it never changes
 * while the process runs.
 *
 * @param value - The document.
 * @param mediaType - Its media type.
 * @returns The body, ETag, and media type.
 */
function toDiscoveryDocument(value: unknown, mediaType: string): IDiscoveryDocument {
    const body = JSON.stringify(value);
    const etag = `"${createHash('sha256').update(body).digest('hex').slice(0, 32)}"`;
    return { body, etag, mediaType };
}

/**
 * Build the Server Card, which points clients at the one endpoint that serves
 * both anonymous callers and members.
 *
 * @param identity - The server identity, shared with the handshake so the two
 *   cannot disagree.
 * @param endpointUrl - The endpoint URL clients connect to (`/mcp`).
 * @returns The card document.
 */
export function buildServerCard(identity: IMcpServerIdentity, endpointUrl: string): Record<string, unknown> {
    return {
        $schema: SERVER_CARD_SCHEMA,
        name: identity.name,
        title: identity.title,
        version: identity.version,
        description: identity.description,
        websiteUrl: identity.websiteUrl,
        icons: identity.icons,
        remotes: [{ type: 'streamable-http', url: endpointUrl, supportedProtocolVersions: SUPPORTED_PROTOCOL_VERSIONS }]
    };
}

/**
 * Build the ARD manifest listing the Server Card.
 *
 * Without `displayName` an ARD validator rejects the whole manifest, and
 * without `representativeQueries` a registry lists the entry but its search
 * never returns it, so both come from the server identity beside the
 * description they paraphrase.
 *
 * The entry identifier takes the form `urn:air:{publisher}:{namespace}:{name}`.
 * The publisher is the site's host, the namespace is `mcp`, and the name is
 * `server`: the site runs one MCP server, at `/mcp`, and the card describes it.
 * `specVersion` is not an ARD member; ARD ignores it, and it stays for readers
 * of the predecessor AI Catalog format.
 *
 * @param identity - The server identity; its site origin gives the publisher,
 *   and its title, description, and queries describe the entry.
 * @param serverCardUrl - Where the card is served; the entry points at it.
 * @returns The manifest document, served at both discovery paths.
 */
export function buildArdManifest(identity: IMcpServerIdentity, serverCardUrl: string): Record<string, unknown> {
    const publisher = new URL(identity.siteUrl).hostname;
    return {
        specVersion: '1.0',
        entries: [{
            identifier: `urn:air:${publisher}:mcp:server`,
            displayName: identity.title,
            type: SERVER_CARD_MEDIA_TYPE,
            url: serverCardUrl,
            description: identity.description,
            representativeQueries: identity.representativeQueries
        }]
    };
}

/**
 * Build an Express handler serving one discovery document with the CORS and
 * caching headers the extension asks for.
 *
 * The global CORS middleware is skipped for these paths (`loaders/express.ts`),
 * because it refuses browser origins other than the site's own and the card
 * must be readable from any origin. Nothing here reads cookies or credentials,
 * so a wildcard origin exposes nothing that is not already public.
 *
 * @param value - The document to serve.
 * @param mediaType - Its media type.
 * @returns A handler for `GET`, `HEAD`, and the `OPTIONS` preflight that
 *   browsers send because `If-None-Match` is not a simple header.
 */
function createDiscoveryHandler(value: unknown, mediaType: string): (req: Request, res: Response) => void {
    const document = toDiscoveryDocument(value, mediaType);
    /**
     * Answer one request for the document: a preflight, a conditional request
     * that already holds the current version, or the document itself.
     *
     * @param req - The request; its method and `If-None-Match` decide the answer.
     * @param res - The response the headers and body are written to.
     */
    return (req: Request, res: Response): void => {
        res.set({
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET',
            'Access-Control-Allow-Headers': 'Content-Type, If-None-Match',
            'Access-Control-Expose-Headers': 'ETag'
        });
        if (req.method === 'OPTIONS') {
            res.status(204).end();
        } else if (req.method !== 'GET' && req.method !== 'HEAD') {
            res.set('Allow', ALLOWED_METHODS).status(405).end();
        } else {
            res.set({ 'Cache-Control': 'public, max-age=3600', ETag: document.etag });
            if (req.get('If-None-Match') === document.etag) {
                res.status(304).end();
            } else {
                res.type(document.mediaType).send(document.body);
            }
        }
    };
}

/**
 * Build the handler for the Server Card. The module mounts the one handler at
 * both the card's address and its earlier alias, so the two serve the same
 * bytes and the same ETag.
 *
 * @param identity - The server identity.
 * @param endpointUrl - The endpoint URL the card points clients at (`/mcp`).
 * @returns The Express handler.
 */
export function createServerCardHandler(identity: IMcpServerIdentity, endpointUrl: string): (req: Request, res: Response) => void {
    return createDiscoveryHandler(buildServerCard(identity, endpointUrl), SERVER_CARD_MEDIA_TYPE);
}

/**
 * Build the handler for the ARD manifest at `/.well-known/ard.json`, the one
 * path ARD consumers are required to fetch.
 *
 * @param identity - The server identity the manifest entry describes.
 * @param serverCardUrl - Where the Server Card is served.
 * @returns The Express handler.
 */
export function createArdManifestHandler(identity: IMcpServerIdentity, serverCardUrl: string): (req: Request, res: Response) => void {
    return createDiscoveryHandler(buildArdManifest(identity, serverCardUrl), ARD_MANIFEST_MEDIA_TYPE);
}

/**
 * Build the handler for the predecessor path `/.well-known/ai-catalog.json`.
 * It serves the same manifest as {@link createArdManifestHandler}, so the two
 * cannot list different entries, under the media type that path was first
 * published with.
 *
 * @param identity - The server identity the manifest entry describes.
 * @param serverCardUrl - Where the Server Card is served.
 * @returns The Express handler.
 */
export function createAiCatalogHandler(identity: IMcpServerIdentity, serverCardUrl: string): (req: Request, res: Response) => void {
    return createDiscoveryHandler(buildArdManifest(identity, serverCardUrl), AI_CATALOG_MEDIA_TYPE);
}
