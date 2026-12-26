/**
 * @fileoverview What the tag service needs in order to record tag changes.
 *
 * The tag service depends on this one method rather than on the whole
 * judgement ledger, because it must never read the ledger or write a judgement.
 */

import type { IAddressTagJudgementAuthor, IAddressTagRecordedChange } from '@/types';

/** Keeps a permanent record of each change to an address's tags. */
export interface IAddressTagChangeRecorder {
    /**
     * Record one tag change that has already been written.
     *
     * @param address - The address whose tag changed.
     * @param change - What happened to the tag.
     * @param author - The admin, machine source, or job that changed it. Never
     *   an agent, because the curator who approves a proposal applies it.
     * @param at - When the tag was written.
     */
    recordChange(address: string, change: IAddressTagRecordedChange, author: IAddressTagJudgementAuthor, at: Date): Promise<void>;
}
