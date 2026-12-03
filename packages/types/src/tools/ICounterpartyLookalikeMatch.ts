/**
 * @fileoverview Addresses that look like the checked address, found among
 * one of its contacts' counterparties.
 *
 * Address poisoning works by sending dust from an address that shares the
 * first and last four characters with one the victim really uses, so the
 * fake shows up in the victim's history. If a contact of the checked address
 * also traded with such a lookalike, one of the two is imitating the other.
 */

/**
 * One contact of the checked address and the lookalikes it also traded with.
 */
export interface ICounterpartyLookalikeMatch {
    /** The contact both the checked address and the lookalikes traded with. */
    contact: string;
    /** Addresses sharing the checked address's first and last four characters. */
    lookalikes: string[];
    /**
     * Those of them that moved at least 1 TRX or 1 USDT with the contact. An
     * address with none has only exchanged spam with the contact, so it is no
     * evidence of a real relationship the checked address could be imitating.
     */
    valueLookalikes: string[];
}
