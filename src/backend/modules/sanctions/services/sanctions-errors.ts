/**
 * @fileoverview Error type the sanctions service throws for bad input.
 *
 * The admin controller maps it to 400, so the service never has to know about
 * HTTP and the controller never has to parse message text.
 */

/**
 * A setting was malformed, such as a country code that is not two letters or
 * a region code without its country prefix. Mapped to 400.
 */
export class SanctionsValidationError extends Error {
    /**
     * @param message - Explanation shown to the administrator as-is.
     */
    constructor(message: string) {
        super(message);
        this.name = 'SanctionsValidationError';
    }
}
