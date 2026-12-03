/**
 * @fileoverview A lookalike match with the check's reading of who imitates whom.
 *
 * When the checked address only ever sent dust to the shared contact, it is
 * behaving like a poisoning address and the lookalike is probably the real
 * one. When it moved real value with the contact, it is the one in use and
 * the lookalike is the imitation.
 */

import type { ICounterpartyLookalikeMatch } from './ICounterpartyLookalikeMatch.js';

/**
 * A lookalike match and which side the check believes is the imitation.
 */
export interface ICounterpartyLookalike extends ICounterpartyLookalikeMatch {
    /**
     * - `imitator`: the checked address looks like the imitation.
     * - `imitated`: the checked address looks like the real one.
     */
    role: 'imitator' | 'imitated';
}
