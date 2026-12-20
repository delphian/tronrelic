/**
 * @fileoverview What kind of thing a piece of judgement evidence points at.
 *
 * Evidence is how a later reader tells whether it has something an earlier
 * judgement did not consider. That comparison only works when each item has a
 * stable reference of a known kind, such as a transaction hash, rather than
 * free text that two authors would word differently.
 */

/**
 * The kind of a judgement's evidence item.
 *
 * - `transaction` — a TRON transaction, referenced by its 64-character hash.
 * - `address` — another TRON address, referenced in base58.
 * - `url` — a web page, referenced by its http or https address.
 * - `other` — anything else, such as a statement made in a support chat,
 *   described in plain text.
 */
export type AddressTagJudgementEvidenceKind = 'transaction' | 'address' | 'url' | 'other';
