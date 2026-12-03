/**
 * @fileoverview Where the counterparty check reads the platform's address tags.
 *
 * The address-tags module publishes its service later in startup than the
 * tools module initializes, so the check resolves it per request behind this
 * interface rather than receiving it at init.
 */

/**
 * Reads the live tags on a set of addresses.
 */
export interface ICounterpartyTagSource {
    /**
     * Read every active tag on the given addresses.
     *
     * @param addresses - Base58 addresses; duplicates are allowed.
     * @returns Tags by address (addresses with none are absent), or null when
     *          the tag service is missing or failed, so the check can report
     *          the tag signals as not checked rather than clear.
     */
    getActiveTags(addresses: readonly string[]): Promise<Record<string, string[]> | null>;
}
