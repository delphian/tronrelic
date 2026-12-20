/**
 * @fileoverview What one entry in an address's judgement ledger decided.
 *
 * The ledger exists so that whoever investigates an address next, usually an
 * AI agent, can see why a tag was added, removed, or left alone, and does not
 * reverse that decision unless it has evidence the earlier decision did not
 * consider. The decision word is what lets a reader tell those cases apart
 * without parsing the reasoning text.
 */

/**
 * The outcome a judgement records.
 *
 * - `assert` — the listed tags belong on the address.
 * - `withdraw` — the listed tags do not belong on the address.
 * - `hedge` — the evidence does not settle it either way, so the tags stay as
 *   they are until the evidence the reasoning names turns up.
 * - `challenge` — disputes an earlier judgement or a current tag without
 *   settling it, and says what would settle it.
 * - `note` — an observation about who the address belongs to that decides
 *   nothing about any tag.
 */
export type AddressTagJudgementDecision = 'assert' | 'withdraw' | 'hedge' | 'challenge' | 'note';
