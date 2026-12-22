/**
 * @fileoverview When a hand-added address tag stops being believed.
 */

/**
 * The expiry of the human claim on one tag assignment.
 *
 * Some facts about an address stop being true without any event to mark it,
 * such as a wallet a business no longer uses. A person who adds a tag for such
 * a fact can give it a lifetime, so the tag is withdrawn when nobody has
 * confirmed it for that long. An assignment without this object never
 * expires. It covers only the human claim: each machine source keeps its own
 * expiry on its own element.
 */
export interface IAddressTagManualExpiry {
    /** The time of the newest evidence behind the tag, which the lifetime is counted from. */
    observedAt: Date;
    /** Days after `observedAt` at which the claim is withdrawn, 1 to `ADDRESS_TAG_MAX_EXPIRY_DAYS`. */
    expiresAfterDays: number;
}
