/**
 * @fileoverview One page of an address's judgement ledger.
 */

import type { IAddressTagJudgement } from './IAddressTagJudgement.js';

/**
 * A page of judgements, newest first, with what a reader needs to tell which
 * entries still stand.
 */
export interface IAddressTagJudgementPage {
    /** The address read, in base58, as the ledger normalized it from the query. */
    address: string;
    /** The entries on this page, newest first. */
    judgements: IAddressTagJudgement[];
    /** Every entry matching the query, so a reader can tell when it saw only part. */
    total: number;
    /**
     * For each entry on the page that a later entry revised, the ids of the
     * entries that revised it. Worked out across the whole ledger, not only
     * this page, so an entry superseded by one on another page is still
     * marked. An entry with no key here still stands.
     */
    supersededBy: Record<string, string[]>;
}
