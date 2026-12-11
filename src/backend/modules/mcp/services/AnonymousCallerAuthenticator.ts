/**
 * @fileoverview Identifies MCP callers who send no credentials.
 *
 * Such a request is admitted as an anonymous caller in the virtual `anonymous`
 * group, counted under the salted hash of its network range. What the caller
 * may then do is decided by the tools granted to that group and its limits,
 * not here.
 *
 * This class is never asked about a request carrying an `Authorization`
 * header. `MemberOrAnonymousCallerAuthenticator` sends those to the OAuth
 * authenticator, so a missing, expired, or revoked token is answered with a
 * 401 and is never served as anonymous. When API keys exist, a key
 * authenticator will take the requests carrying a key before this one is asked.
 */

import type { Request } from 'express';
import { MCP_ANONYMOUS_GROUP_ID } from '@/types';
import type { AnonymousCallerKeyer } from './AnonymousCallerKeyer.js';
import type { IMcpCallerAuthenticator, McpAuthOutcome } from './IMcpCallerAuthenticator.js';
import { readClientName } from './readClientName.js';

/**
 * Authenticator for the requests to `/mcp` that carry no credentials.
 */
export class AnonymousCallerAuthenticator implements IMcpCallerAuthenticator {
    readonly endpoint = 'oauth' as const;

    /**
     * @param keyer - Turns the request address into the caller's id.
     */
    constructor(private readonly keyer: AnonymousCallerKeyer) {}

    /**
     * Admit the request as an anonymous caller.
     *
     * @param req - The incoming request, body not yet parsed.
     * @returns The anonymous caller. This authenticator never refuses.
     */
    async authenticate(req: Request): Promise<McpAuthOutcome> {
        const clientName = readClientName(req);
        return {
            kind: 'ok',
            caller: {
                endpoint: this.endpoint,
                principalKind: 'anonymous',
                principalId: this.keyer.keyFor(req.ip),
                groups: [MCP_ANONYMOUS_GROUP_ID],
                ...(req.ip ? { ip: req.ip } : {}),
                ...(clientName ? { clientName } : {})
            }
        };
    }
}
