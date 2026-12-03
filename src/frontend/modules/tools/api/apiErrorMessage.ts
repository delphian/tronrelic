/**
 * @fileoverview Turns a failed tools API call into a message a person can read.
 *
 * The tools routes answer a refusal with `{ error }` or `{ message }`, which
 * says what went wrong, such as an invalid address, a page that already holds
 * an address, or the per-minute limit. Every caller in this module shows that
 * text, so the lookup lives in one place.
 */

import { isAxiosError } from 'axios';

/**
 * Pick the message to show for a failed call, preferring the backend's own
 * explanation over the generic one.
 *
 * @param error - What the call threw.
 * @param fallback - The message to use when the backend gave none.
 * @returns The message to show.
 */
export function apiErrorMessage(error: unknown, fallback: string): string {
    let message = error instanceof Error && !isAxiosError(error) ? error.message : fallback;
    if (isAxiosError<{ message?: string; error?: string }>(error)) {
        message = error.response?.data?.message || error.response?.data?.error || fallback;
    }

    return message;
}
