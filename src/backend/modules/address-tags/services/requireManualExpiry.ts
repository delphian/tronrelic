/**
 * @fileoverview The rules for what counts as a valid expiry on an address tag.
 *
 * A machine source, an admin, and an AI agent can each give a tag an expiry.
 * The tag service and the propose tool check them all here, so an agent learns
 * at the call that an expiry is not acceptable, rather than a curator learning
 * it when the approval fails.
 */

import type { IAddressTagCreateInput, IAddressTagManualExpiry } from '@/types';
import { ADDRESS_TAG_MAX_EXPIRY_DAYS, getAddressTagExpiresAt } from '@/types';

/**
 * How far into the future an `observedAt` may be. A small allowance covers
 * clock drift between the caller and this server; anything further is a bug or
 * a mistake, and accepting it would keep the tag from expiring on time.
 */
const OBSERVED_AT_FUTURE_TOLERANCE_MS = 5 * 60 * 1000;

/**
 * Enforce a usable observation time, since a date in the future would keep the
 * tag from expiring.
 *
 * @param observedAt - The caller's date, which may arrive unchecked from a plugin.
 * @param now - The time the date is judged against.
 * @returns The date as a fresh `Date`.
 */
export function requireObservedAt(observedAt: Date, now: Date): Date {
    const time = observedAt instanceof Date ? observedAt.getTime() : Number.NaN;
    if (!Number.isFinite(time)) {
        throw new Error('Invalid observedAt: must be a valid Date');
    }
    if (time > now.getTime() + OBSERVED_AT_FUTURE_TOLERANCE_MS) {
        throw new Error(`Invalid observedAt: ${observedAt.toISOString()} is in the future`);
    }
    return new Date(time);
}

/**
 * Enforce a whole-day expiry within the accepted range, so the expiry
 * arithmetic always yields a real time.
 *
 * @param days - The caller's expiry, which may arrive unchecked.
 * @returns The validated number of days.
 */
export function requireExpiryDays(days: number): number {
    if (!Number.isInteger(days) || days < 1 || days > ADDRESS_TAG_MAX_EXPIRY_DAYS) {
        throw new Error(`Invalid expiresAfterDays: must be a whole number from 1 to ${ADDRESS_TAG_MAX_EXPIRY_DAYS}`);
    }
    return days;
}

/**
 * Whether a claim observed at `observedAt` has passed its expiry. The one
 * place the rule lives, so every path agrees to the millisecond on which tags
 * have aged out.
 *
 * @param observedAt - The claim's newest evidence.
 * @param expiresAfterDays - The claim's lifetime.
 * @param now - The time to judge against.
 * @returns True once the claim is due to be withdrawn.
 */
export function hasExpired(observedAt: Date, expiresAfterDays: number, now: Date): boolean {
    return getAddressTagExpiresAt(observedAt, expiresAfterDays).getTime() <= now.getTime();
}

/**
 * Read the expiry a caller asked for on a hand-added tag.
 *
 * An expiry already in the past is refused rather than stored, because the
 * tag would go live and then vanish at the next expiry run.
 *
 * @param input - The caller's create input.
 * @param now - The time of the write, and the default evidence date.
 * @returns The validated expiry, null when the caller asked for a permanent
 *   tag, or undefined when the caller said nothing about expiry.
 */
export function requireManualExpiry(
    input: Pick<IAddressTagCreateInput, 'expiresAfterDays' | 'observedAt'>,
    now: Date
): IAddressTagManualExpiry | null | undefined {
    let expiry: IAddressTagManualExpiry | null | undefined;
    if (input.expiresAfterDays === undefined || input.expiresAfterDays === null) {
        if (input.observedAt !== undefined) {
            throw new Error('Invalid observedAt: give it only together with expiresAfterDays');
        }
        expiry = input.expiresAfterDays;
    } else {
        const expiresAfterDays = requireExpiryDays(input.expiresAfterDays);
        const observedAt = input.observedAt === undefined ? now : requireObservedAt(input.observedAt, now);
        if (hasExpired(observedAt, expiresAfterDays, now)) {
            throw new Error(`Invalid expiry: ${expiresAfterDays} days after ${observedAt.toISOString()} has already passed`);
        }
        expiry = { observedAt, expiresAfterDays };
    }
    return expiry;
}
