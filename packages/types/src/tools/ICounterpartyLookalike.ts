/**
 * @fileoverview A lookalike match with the check's reading of who imitates whom.
 *
 * Deciding which side is real needs evidence from both. When the checked
 * address moved real value with the shared contact, it is the one in use and
 * the lookalike is the imitation. When it moved none but a lookalike did, the
 * checked address is behaving like a poisoning address. When neither moved
 * value, both have only exchanged spam with the contact, and which one is
 * genuine is not established.
 */

import type { ICounterpartyLookalikeMatch } from './ICounterpartyLookalikeMatch.js';

/**
 * A lookalike match and which side the check believes is the imitation.
 */
export interface ICounterpartyLookalike extends ICounterpartyLookalikeMatch {
    /**
     * - `imitator`: the checked address looks like the imitation.
     * - `imitated`: the checked address looks like the real one.
     * - `unproven`: neither side moved value with the contact, so which one
     *   is real is not established.
     */
    role: 'imitator' | 'imitated' | 'unproven';
}
