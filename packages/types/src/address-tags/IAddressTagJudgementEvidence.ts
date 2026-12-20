/**
 * @fileoverview One piece of evidence a judgement cites.
 */

import type { AddressTagJudgementEvidenceKind } from './AddressTagJudgementEvidenceKind.js';

/**
 * One item of evidence behind a judgement.
 *
 * The `ref` is what a later reader compares against its own findings to decide
 * whether it has new evidence, so it must be the thing itself (a hash, an
 * address, a URL) and not a description of it. The `note` says what the item
 * shows.
 */
export interface IAddressTagJudgementEvidence {
    /** What kind of thing `ref` points at, which decides how it is validated. */
    kind: AddressTagJudgementEvidenceKind;
    /** The transaction hash, base58 address, URL, or short description. */
    ref: string;
    /** What this item shows, such as "renter paid 40 TRX to this address". */
    note?: string;
}
