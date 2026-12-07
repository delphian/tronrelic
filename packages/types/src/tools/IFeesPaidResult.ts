/**
 * @fileoverview The answer of one fees paid check.
 *
 * `POST /api/tools/fees-paid/check` returns this, and the tool's page renders
 * it. Every optional part is null when it could not be read, so the page
 * still shows the fee figures when the account, the price, or a rental quote
 * is missing.
 */

import type { FeesPaidStatus } from './FeesPaidStatus.js';
import type { IFeesPaidAccount } from './IFeesPaidAccount.js';
import type { IFeesPaidBurn } from './IFeesPaidBurn.js';
import type { IFeesPaidRental } from './IFeesPaidRental.js';
import type { IFeesPaidTrxPrice } from './IFeesPaidTrxPrice.js';
import type { IFeesPaidWindow } from './IFeesPaidWindow.js';

/**
 * What one wallet paid in fees, its state now, and what renting would have cost.
 */
export interface IFeesPaidResult {
    /** The checked wallet, base58. */
    address: string;
    /** Which answer this is. */
    status: FeesPaidStatus;
    /** The stored chain history the check could read. */
    window: IFeesPaidWindow;
    /**
     * ISO 8601 time the summed calls start at. Later than `window.start` when
     * the wallet signed more calls than one check sums.
     */
    coveredFrom: string;
    /** Whole days from `coveredFrom` to `window.end`, at least 1. */
    coveredDays: number;
    /** True when only the wallet's newest calls were summed. */
    truncated: boolean;
    /** The fee figures, or null when no account exists at the address. */
    burn: IFeesPaidBurn | null;
    /** The wallet's state now, or null when it could not be read or no account exists. */
    account: IFeesPaidAccount | null;
    /** The cheapest rental quote for the burned energy, or null when nothing was burned or no quote was given. */
    rental: IFeesPaidRental | null;
    /**
     * The energy burn scaled to 30 days at the rate the summed calls show.
     * Null when nothing was burned, and when the summed calls cover less than
     * a day, which is too short a sample to project a month from.
     */
    projectedMonthlyFeeTrx: number | null;
    /** The latest TRX close for dollar amounts, or null when none is recent enough. */
    trxUsd: IFeesPaidTrxPrice | null;
    /** ISO 8601 time the check ran. */
    checkedAt: string;
}
