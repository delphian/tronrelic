/**
 * @fileoverview Client-side API helpers for the per-wallet account-history
 * detail endpoints.
 *
 * These back the wallet-detail view on the profile Wallets tab. Both are
 * same-origin fetches, so the browser attaches the Better Auth session cookie
 * automatically and the backend enforces ownership of the `:address` before
 * answering — an address the caller has not verified returns 404. Centralising
 * the request shapes here gives the UI one typed surface and keeps components
 * from hand-rolling fetches.
 */

import type {
    FlowGranularity,
    IAccountTransactionPage,
    IActivityCalendarBucket,
    IWalletActivitySummary,
    IWalletFlowBucket
} from '@/types';
import { parseJsonResponse } from './http';

/**
 * Address → human-friendly label map sent beside the wallet summary and
 * transactions. The backend has no source of address names today, so the map
 * is always empty; callers fall back to the truncated raw address.
 */
export type IAddressLabelMap = Record<string, string>;

/**
 * The activity summary plus the labels resolved for its counterparty
 * addresses, so the UI can show entity names instead of raw base58.
 */
export interface IWalletSummaryResult {
    /** The wallet's activity summary. */
    summary: IWalletActivitySummary;
    /** Labels for the summary's counterparty addresses (misses omitted). */
    labels: IAddressLabelMap;
}

/**
 * A transaction page plus labels for the from/to addresses it contains.
 */
export type IWalletTransactionPage = IAccountTransactionPage & {
    /** Labels for addresses appearing in the page (misses omitted). */
    labels?: IAddressLabelMap;
};

/**
 * Fetch the batched activity summary (heatmap, stats, resources, flow,
 * counterparties) for one wallet the caller owns, plus resolved address
 * labels for its counterparties.
 *
 * @param address - The base58 wallet whose summary to load.
 * @returns The wallet's activity summary and counterparty labels.
 */
export async function fetchWalletSummary(address: string): Promise<IWalletSummaryResult> {
    const body = await parseJsonResponse<{ summary: IWalletActivitySummary; labels?: IAddressLabelMap }>(
        await fetch(`/api/account-history/me/wallets/${encodeURIComponent(address)}/summary`, { cache: 'no-store' })
    );
    return { summary: body.summary, labels: body.labels ?? {} };
}

/**
 * Fetch the inflow/outflow buckets for one wallet the caller owns at a chosen
 * time resolution. Backs the flow chart's precision selector: the initial render
 * uses the monthly `flow` already present in the summary, and switching to a
 * finer resolution calls this rather than re-fetching the whole summary.
 *
 * An optional `counterparty` scopes the series to money moved with that one
 * address, backing the chart's counterparty dropdown. Because the summary's
 * `flow` is always unfiltered, selecting a counterparty must re-fetch through
 * here even for the monthly view.
 *
 * @param address - The base58 wallet whose flow to load.
 * @param granularity - Bucket width: `'month'`, `'week'`, or `'day'`.
 * @param counterparty - Optional base58 address to scope the series to; omit for all counterparties.
 * @returns The flow buckets at the requested resolution, oldest first.
 */
export async function fetchWalletFlow(
    address: string,
    granularity: FlowGranularity,
    counterparty?: string
): Promise<IWalletFlowBucket[]> {
    const params = new URLSearchParams({ granularity });
    if (counterparty) {
        params.set('counterparty', counterparty);
    }
    const body = await parseJsonResponse<{ flow: IWalletFlowBucket[] }>(
        await fetch(`/api/account-history/me/wallets/${encodeURIComponent(address)}/flow?${params.toString()}`, {
            cache: 'no-store'
        })
    );
    return body.flow;
}

/**
 * Fetch the activity-calendar buckets for one wallet the caller owns, scoped to
 * one counterparty. Backs the calendar when the flow chart's counterparty
 * dropdown is set: the summary's `calendar` is always unfiltered, so a scoped
 * calendar has to come from here.
 *
 * @param address - The base58 wallet whose activity to count.
 * @param counterparty - Optional base58 address to scope the counts to; omit for all counterparties.
 * @returns Per-day transaction counts over the calendar window, oldest first.
 */
export async function fetchWalletCalendar(address: string, counterparty?: string): Promise<IActivityCalendarBucket[]> {
    const params = new URLSearchParams();
    if (counterparty) {
        params.set('counterparty', counterparty);
    }
    const query = params.toString();
    const body = await parseJsonResponse<{ calendar: IActivityCalendarBucket[] }>(
        await fetch(`/api/account-history/me/wallets/${encodeURIComponent(address)}/calendar${query ? `?${query}` : ''}`, {
            cache: 'no-store'
        })
    );
    return body.calendar;
}

/**
 * Fetch a page of the decoded transaction feed for one wallet the caller owns.
 *
 * @param address - The base58 wallet whose history to read.
 * @param limit - Page size (the backend clamps to a sane maximum).
 * @param offset - Row offset for pagination.
 * @returns A page of transactions, the total row count, and address labels.
 */
export async function fetchWalletTransactions(
    address: string,
    limit: number,
    offset: number
): Promise<IWalletTransactionPage> {
    const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
    const body = await parseJsonResponse<IWalletTransactionPage>(
        await fetch(`/api/account-history/me/wallets/${encodeURIComponent(address)}/transactions?${params.toString()}`, {
            cache: 'no-store'
        })
    );
    return body;
}
