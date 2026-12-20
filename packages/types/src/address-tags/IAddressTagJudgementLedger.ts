/**
 * @fileoverview Contract for the address judgement ledger.
 *
 * The ledger records why tags on an address were added, removed, or left
 * alone, so the next investigator does not undo a decision without new
 * evidence. It is shown only to admins and to AI agents an admin has granted
 * it to, so it is deliberately not part of the `'address-tags'` registry
 * service that plugins and public surfaces read.
 */

import type { IAddressTagJudgement } from './IAddressTagJudgement.js';
import type { IAddressTagJudgementAuthor } from './IAddressTagJudgementAuthor.js';
import type { IAddressTagJudgementInput } from './IAddressTagJudgementInput.js';
import type { IAddressTagJudgementPage } from './IAddressTagJudgementPage.js';
import type { IAddressTagJudgementProposal } from './IAddressTagJudgementProposal.js';
import type { IAddressTagJudgementQuery } from './IAddressTagJudgementQuery.js';

/**
 * Append-only storage of judgements, one ledger per address. There is no
 * method that edits or deletes an entry; a decision is revised by appending an
 * entry that supersedes it.
 */
export interface IAddressTagJudgementLedger {
    /**
     * Check an entry the way `appendJudgement` would, without writing it. A
     * caller that holds an entry for later, such as a proposed tag change
     * waiting for a curator, uses this so a bad entry is refused when it is
     * made rather than when it is approved.
     *
     * @param input - The entry to check.
     * @returns The entry trimmed and with duplicates dropped, as it would be stored.
     */
    validateJudgement(input: IAddressTagJudgementInput): Promise<IAddressTagJudgementInput>;

    /**
     * Validate an entry and add it to its address's ledger.
     *
     * @param input - What the author wrote.
     * @param author - Who wrote it, from the trusted request or tool-call context.
     * @param proposal - The curator's decision, when the entry comes from a proposed tag change.
     * @returns The stored entry with its id and time.
     */
    appendJudgement(
        input: IAddressTagJudgementInput,
        author: IAddressTagJudgementAuthor,
        proposal?: IAddressTagJudgementProposal
    ): Promise<IAddressTagJudgement>;

    /**
     * Read one address's ledger, newest entry first.
     *
     * @param query - The address, an optional tag filter, and the page window.
     * @returns The page, its total, and which of its entries were superseded.
     */
    getJudgements(query: IAddressTagJudgementQuery): Promise<IAddressTagJudgementPage>;
}
