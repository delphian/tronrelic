/**
 * @fileoverview How sure the author of a judgement was.
 *
 * A later reader weighs an old decision by how firmly it was made: a `low`
 * confidence withdrawal is easier to revisit than a `high` one. Three plain
 * levels are used rather than a number, because a number suggests a precision
 * no one investigating an address has.
 */

/** The author's confidence in a judgement's decision. */
export type AddressTagJudgementConfidence = 'low' | 'medium' | 'high';
