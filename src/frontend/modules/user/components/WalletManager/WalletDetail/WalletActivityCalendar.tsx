'use client';

/**
 * @fileoverview The activity calendar panel — wraps the reusable CalendarHeatmap
 * in a core Panel. Kept as a thin adapter so the heatmap primitive stays
 * domain-free while this view supplies the section title.
 *
 * The calendar follows the counterparty chosen in the flow chart above it, so
 * both panels describe the same counterparty. The summary carries only the
 * unfiltered calendar, which paints the first render; a chosen counterparty
 * fetches its own calendar.
 *
 * The counterparty line, the empty-state text, and the counts always describe
 * the same scope. They are held together in one piece of state and replaced in a single
 * update when a response lands, so a selection that is still loading — or one
 * whose request failed — leaves the previous scope on screen under its own
 * name instead of relabelling it. A spinner in the header row says that a
 * newer scope is on its way.
 */

import { useEffect, useState } from 'react';
import type { IActivityCalendarBucket } from '@/types';
import { CalendarHeatmap } from '../../../../../features/charts';
import { Panel } from '../../../../../components/ui/Panel';
import { Spinner } from '../../../../../components/ui/Spinner';
import { TronAddress } from '../../../../../components/ui/TronAddress';
import { fetchWalletCalendar } from '../../../api/account-history-user.api';
import styles from './WalletDetail.module.scss';

/**
 * Props for {@link WalletActivityCalendar}.
 */
interface IWalletActivityCalendarProps {
    /** The owned wallet, used to fetch a calendar scoped to a counterparty. */
    address: string;
    /** Unfiltered per-day transaction counts from the summary, shown when no counterparty is chosen. */
    calendar: IActivityCalendarBucket[];
    /** The counterparty chosen in the flow chart; empty means all counterparties. */
    counterparty: string;
    /** Human-friendly name for the counterparty, when the backend sent one. */
    counterpartyLabel?: string;
}

/**
 * The counts currently painted, together with the counterparty they were
 * fetched for. The two travel as one object because they have to change in the
 * same update: keeping the scope in a separate state would let a render land
 * between the two writes and caption one selection's counts with another's
 * name.
 */
interface IShownCalendar {
    /** The counterparty these counts cover; empty means all counterparties. */
    counterparty: string;
    /** Human-friendly name for that counterparty, when the backend sent one. */
    counterpartyLabel?: string;
    /** Per-day transaction counts for that counterparty. */
    buckets: IActivityCalendarBucket[];
}

/**
 * Render the wallet's recent activity as a contributions-style heatmap, scoped
 * to the flow chart's counterparty when one is chosen.
 *
 * @param props - {@link IWalletActivityCalendarProps}.
 * @returns The activity calendar panel.
 */
export function WalletActivityCalendar({ address, calendar, counterparty, counterpartyLabel }: IWalletActivityCalendarProps) {
    const [shown, setShown] = useState<IShownCalendar>({ counterparty: '', buckets: calendar });
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);

    // Show the summary's calendar for all counterparties, and fetch a scoped one
    // when a counterparty is chosen. The new scope is published with its counts
    // on success only, so a request that is still in flight or that failed
    // leaves the previous scope captioned with its own name rather than the one
    // the viewer just picked. A cancelled flag drops a stale response when the
    // choice changes mid-flight.
    useEffect(() => {
        if (!counterparty) {
            setShown({ counterparty: '', buckets: calendar });
            setError(null);
            setLoading(false);
            return;
        }
        let cancelled = false;
        setLoading(true);
        setError(null);
        fetchWalletCalendar(address, counterparty)
            .then((next) => {
                if (!cancelled) {
                    setShown({ counterparty, counterpartyLabel, buckets: next });
                }
            })
            .catch(() => {
                if (!cancelled) {
                    setError('Could not load the calendar for this counterparty.');
                }
            })
            .finally(() => {
                if (!cancelled) {
                    setLoading(false);
                }
            });
        return () => {
            cancelled = true;
        };
    }, [address, calendar, counterparty, counterpartyLabel]);

    return (
        <Panel
            title="Activity calendar"
            meta="Transactions per day"
            actions={loading ? <Spinner size={14} label="Loading the calendar for the chosen counterparty" /> : undefined}
        >
            {error && <p className="alert">{error}</p>}
            {/*
              * The counterparty is named here rather than in the panel's meta,
              * which Panel renders inside a <p>: the address chip carries its
              * tools menu in a <div>, and a <div> inside a <p> is invalid markup.
              * It reads from `shown` so the name and the counts describe one scope.
              */}
            {shown.counterparty && (
                <div className={styles.calendar_scope}>
                    With <TronAddress address={shown.counterparty} label={shown.counterpartyLabel} />
                </div>
            )}
            <CalendarHeatmap
                data={shown.buckets}
                emptyLabel={shown.counterparty ? 'No transactions with this counterparty in the recent window.' : 'No activity in the recent window.'}
            />
        </Panel>
    );
}
