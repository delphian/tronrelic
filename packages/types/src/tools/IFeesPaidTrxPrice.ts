/**
 * @fileoverview The TRX price a fees paid check shows dollar amounts at.
 */

/**
 * One daily TRX close.
 */
export interface IFeesPaidTrxPrice {
    /** One TRX in US dollars at that day's close. */
    priceUsd: number;
    /** The close's UTC day, `YYYY-MM-DD`, shown so the reader knows how old the price is. */
    day: string;
}
