/**
 * @fileoverview How many contacts the counterparty check searches for lookalike addresses.
 *
 * Shared by the chain reader, which caps its search at this many of the
 * checked address's busiest contacts, and the check's result, which tells the
 * visitor how many were searched. One number, so the two cannot disagree.
 */

/**
 * The busiest contacts searched for addresses sharing the checked address's
 * first and last four characters. Each one widens the query, and poisoning
 * targets the contacts an address deals with most.
 */
export const COUNTERPARTY_LOOKALIKE_CONTACT_LIMIT = 200;
