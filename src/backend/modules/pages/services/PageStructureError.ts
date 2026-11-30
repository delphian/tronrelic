/**
 * @fileoverview The error the page structure service throws when it refuses
 * a change.
 *
 * The Structure tab shows the message to the admin, so the controller has to
 * tell a refusal apart from an infrastructure failure, and has to know
 * whether the root was missing or the input was wrong to choose the status.
 * A dedicated class with a code makes both a type check.
 */

/** Why a page structure change was refused. */
export type PageStructureErrorCode = 'invalid' | 'not-found';

/**
 * A page structure change refused because of what the caller sent. The
 * message is written to be shown to the admin.
 */
export class PageStructureError extends Error {
    /**
     * @param code - `invalid` for input the admin can correct, `not-found`
     *   when the root named in the request does not exist.
     * @param message - What was wrong, phrased so the admin can fix it.
     */
    constructor(readonly code: PageStructureErrorCode, message: string) {
        super(message);
        this.name = 'PageStructureError';
    }
}
