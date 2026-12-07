/**
 * @fileoverview One answer to the `http.energyRentalQuotes` waterfall hook.
 *
 * A component that tracks energy rental providers contributes the cheapest
 * price it knows for the energy core asked about. Core compares the cheapest
 * contributed quote with what a wallet burned and shows the difference.
 *
 * Both links are pages on this site, never a provider's own address. Core
 * shows them as ordinary on-site links, so the contributor's own pages keep
 * every decision about outbound and referral links.
 *
 * @see {@link ../../../../docs/system/system-hooks.md} for the hook contract.
 * @module types/hooks/IEnergyRentalQuote
 */

/**
 * What renting the asked-for energy would cost at one provider.
 */
export interface IEnergyRentalQuote {
    /** The provider's display name, shown in the comparison sentence. */
    providerName: string;

    /**
     * Root-relative address of this site's page about the provider, beginning
     * with `/`, or null when there is none. Core drops a value that is not
     * root-relative.
     */
    providerPath: string | null;

    /**
     * Root-relative address of this site's page comparing providers, beginning
     * with `/`, or null when there is none.
     */
    comparisonPath: string | null;

    /** How many providers the contributor could price the energy at; this quote is the cheapest of them. */
    comparedCount: number;

    /** Total cost in TRX of renting the energy over the whole period. */
    totalTrx: number;

    /**
     * Energy the quote covers over the period. At least the energy asked for,
     * since a contributor rounds up to what the provider sells.
     */
    energy: number;

    /** Length of each rental the total is built from, in minutes. */
    durationMinutes: number;

    /** How many rentals of that length the total assumes. */
    purchases: number;

    /** ISO 8601 time the provider's price was read, so the reader can judge its age. */
    capturedAt: string;
}
