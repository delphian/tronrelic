/**
 * @fileoverview Who wrote a judgement.
 */

import type { ToolTriggerPath } from '../ai-tools/IToolInvocationContext.js';

/**
 * The author of a judgement, taken from the authenticated request or the AI
 * tool call's trusted context and never from what the author typed. A reader
 * weighs an admin's judgement differently from an agent's, and an agent may
 * have been reading text an attacker planted, so the two must be told apart.
 */
export interface IAddressTagJudgementAuthor {
    /**
     * `admin` for a person on the admin page or API, `agent` for an AI tool
     * call. `system` appears only on an automatic `change` entry, when a
     * machine source or the expiry job changed the tag and no person did.
     */
    kind: 'admin' | 'agent' | 'system';
    /**
     * Better Auth user id of the admin, or of the user the agent ran for. A
     * `system:` id such as `system:service-token` when no person is behind it.
     * For `system`, the machine source's id or `system:expiry`.
     */
    id: string;
    /** For an agent, how its run was started, such as `mcp` or `interactive`. */
    trigger?: ToolTriggerPath;
}
