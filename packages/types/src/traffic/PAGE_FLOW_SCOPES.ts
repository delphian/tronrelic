/**
 * @fileoverview Every page flow scope, as a runtime list.
 *
 * Why it exists: the backend validates a requested scope against this list and
 * the admin panel offers it as a choice, so both read one definition instead of
 * keeping two copies that could drift apart.
 */

import type { PageFlowScope } from './PageFlowScope.js';

/**
 * The scopes a page flow read accepts, in the order the admin panel lists
 * them. `entry` comes first because it is the default.
 */
export const PAGE_FLOW_SCOPES: readonly PageFlowScope[] = ['entry', 'any'];
