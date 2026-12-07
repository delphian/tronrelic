/**
 * @fileoverview Choosing which rental quote the fees paid check shows.
 *
 * Quotes arrive through the `http.energyRentalQuotes` hook from whichever
 * components track energy rental providers. Those components are not core,
 * so every quote is checked here before any of it reaches a visitor:
 *
 * - A quote must cover at least the energy asked for and carry a usable price.
 * - Its links must be paths on this site. A contributor cannot send the
 *   visitor to another site through the check.
 * - Only the fields of `IEnergyRentalQuote` are copied to the answer, so a
 *   contributor cannot add a field of its own to a public response.
 */

import type { IEnergyRentalQuote } from '@/types';

/**
 * The address a candidate link is resolved against to prove it stays on this
 * site. The host is a placeholder and not the deployment's own address,
 * because only whether the link keeps the base's origin decides the answer,
 * and a fixed value makes the check behave the same in every environment.
 */
const SAME_SITE_BASE = 'https://same-site.invalid';

/**
 * Whether a link carries an ASCII control character. A URL parser strips a
 * tab, newline, or carriage return and percent-encodes the rest before it
 * reads the link, so the text a contributor sent is not the text a browser
 * follows, and no link may carry one.
 */
function hasControlCharacter(path: string): boolean {
    let found = false;
    for (let index = 0; index < path.length && !found; index += 1) {
        const code = path.charCodeAt(index);
        found = code < 0x20 || code === 0x7f;
    }
    return found;
}

/** Whether a link, resolved the way a browser resolves it, stays on the origin it was resolved against. */
function resolvesOnSite(path: string): boolean {
    let onSite = false;
    try {
        onSite = new URL(path, SAME_SITE_BASE).origin === SAME_SITE_BASE;
    } catch {
        onSite = false;
    }
    return onSite;
}

/**
 * Keep a link only when it is a path on this site.
 *
 * Testing the leading characters is not enough on its own. A URL parser
 * removes an ASCII tab, newline, or carriage return before it reads the
 * leading slashes, so a link written as a slash, a tab, and a second slash
 * passes a `//` test and a browser still resolves it to another site. Control
 * characters are therefore refused outright, and the link is then resolved
 * against a fixed base so the origin it would reach decides the answer. A
 * backslash is refused because some browsers treat it as a forward slash.
 *
 * @param path - The path a contributor gave.
 * @returns The path, or null when it is missing or could leave the site.
 */
function toSitePath(path: string | null | undefined): string | null {
    const usable = typeof path === 'string'
        && path.startsWith('/')
        && !path.startsWith('//')
        && !path.includes('\\')
        && !hasControlCharacter(path)
        && resolvesOnSite(path);
    return usable ? path : null;
}

/** Whether a quote names a provider, covers the energy asked for, and has a price worth comparing. */
function isUsableQuote(quote: IEnergyRentalQuote, energy: number): boolean {
    return typeof quote.providerName === 'string'
        && quote.providerName.trim().length > 0
        && Number.isFinite(quote.totalTrx)
        && quote.totalTrx > 0
        && Number.isFinite(quote.energy)
        && quote.energy >= energy;
}

/**
 * Pick the cheapest usable quote.
 *
 * @param quotes - Every quote the hook's contributors returned.
 * @param energy - The energy the check asked a price for, which a quote must cover in full.
 * @returns A copy of the cheapest quote holding only the contract's fields, with its links reduced to paths on this site, or null when none is usable.
 */
export function pickCheapestRentalQuote(quotes: ReadonlyArray<IEnergyRentalQuote>, energy: number): IEnergyRentalQuote | null {
    let cheapest: IEnergyRentalQuote | null = null;
    for (const quote of quotes) {
        if (isUsableQuote(quote, energy) && (cheapest === null || quote.totalTrx < cheapest.totalTrx)) {
            cheapest = quote;
        }
    }
    return cheapest === null
        ? null
        : {
            providerName: cheapest.providerName.trim(),
            providerPath: toSitePath(cheapest.providerPath),
            comparisonPath: toSitePath(cheapest.comparisonPath),
            comparedCount: cheapest.comparedCount,
            totalTrx: cheapest.totalTrx,
            energy: cheapest.energy,
            durationMinutes: cheapest.durationMinutes,
            purchases: cheapest.purchases,
            capturedAt: cheapest.capturedAt
        };
}
