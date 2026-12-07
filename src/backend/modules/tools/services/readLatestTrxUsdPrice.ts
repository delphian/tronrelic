/**
 * @fileoverview Reading the latest TRX price for the fees paid check's dollar amounts.
 *
 * The price history module keeps one TRX close per UTC day and publishes it
 * as `'price-history'`. The service is resolved on each call, because that
 * module publishes it after the tools module is built, and a deployment
 * without ClickHouse never publishes it. A missing price only hides the
 * dollar amounts, so every failure here ends as null.
 */

import type { IFeesPaidTrxPrice, IPriceHistoryService, IServiceRegistry } from '@/types';
import { PRICE_ASSET_TRX } from '@/types';

/** One day in milliseconds. */
const DAY_MS = 86_400_000;

/**
 * The oldest close worth showing. Today's close does not exist until the day
 * ends and the backfill can run a day behind, so the newest close is usually
 * one or two days old. Anything older is left out instead of shown as current.
 */
const TRX_USD_MAX_AGE_DAYS = 3;

/** Format a time as the UTC day price history is keyed by, `YYYY-MM-DD`. */
function toUtcDay(time: number): string {
    return new Date(time).toISOString().slice(0, 10);
}

/**
 * Read the newest TRX close no older than three days.
 *
 * @param serviceRegistry - Where the price history service is published.
 * @param now - The current time in milliseconds, passed in so a test can fix it.
 * @returns The close and its day, or null when the service is missing, fails, or holds no recent close.
 */
export async function readLatestTrxUsdPrice(serviceRegistry: IServiceRegistry, now: number): Promise<IFeesPaidTrxPrice | null> {
    let price: IFeesPaidTrxPrice | null = null;
    const prices = serviceRegistry.get<IPriceHistoryService>('price-history');
    if (prices) {
        const series = await prices.getSeries(PRICE_ASSET_TRX, toUtcDay(now - TRX_USD_MAX_AGE_DAYS * DAY_MS), toUtcDay(now));
        for (const point of series) {
            const usable = Number.isFinite(point.priceUsd) && point.priceUsd > 0;
            if (usable && (price === null || point.day > price.day)) {
                price = { priceUsd: point.priceUsd, day: point.day };
            }
        }
    }
    return price;
}
