'use client';

/**
 * @fileoverview The Goals tab's chart of the selected goal over time.
 *
 * The goal table says how often a goal was reached across the whole window,
 * which hides whether that was a steady trickle or one burst. This panel draws
 * the goal's events and visitors per hour or per day, so an operator can see
 * when it happened and line it up with the traffic on the Analytics tab.
 *
 * Bars rather than a line, for the reason the Analytics tab's trend gives:
 * each bucket is a separate count, and a visitor who reached the goal in three
 * hours counts once in each, so a line would invite adding the visitor bars up.
 * The legend gives the window totals from the goal's summary row instead.
 *
 * Client-only and fetched after mount, like every panel on this admin page.
 * The previous chart stays on screen while a window or refresh change reloads
 * it. Selecting a different goal clears it instead, so the bars are never from
 * one goal while the legend totals are from another.
 */

import { useMemo } from 'react';
import { BarChart } from '../../../../../features/charts/components/BarChart';
import type { BarChartSeries } from '../../../../../features/charts/components/BarChart';
import { Panel } from '../../../../../components/ui/Panel';
import { useNumberFormat } from '../../../../localization';
import { adminGetGoalTrend } from '../../../api';
import type { IGoalReadOptions, ITrafficGoalSummary, ITrafficGoalTrend } from '../../../api';
import { PanelBody } from '../PanelBody';
import { useLatestRead } from '../../../hooks/useLatestRead';
import { useTrendBucketFormatters } from '../../../hooks/useTrendBucketFormatters';

/**
 * Props for the selected goal's chart.
 */
interface IGoalTrendPanelProps {
    /** The goal to chart, as selected in the goals table. */
    goal: string;
    /**
     * The goal's row from the goals table, whose window totals label the
     * legend. Null while the table is reloading, which leaves the legend bare.
     */
    summary: ITrafficGoalSummary | null;
    /** The window and bot filter from the page's global controls. */
    options: IGoalReadOptions;
    /** The page's shared refresh clock; each tick reloads the chart in place. */
    refreshSignal?: number;
}

/**
 * Draw one goal's events and visitors per bucket across the window.
 *
 * @param props - The goal, its summary row, the window, and the refresh clock.
 * @returns The chart panel.
 */
export function GoalTrendPanel({ goal, summary, options, refreshSignal }: IGoalTrendPanelProps) {
    const { format } = useNumberFormat();

    /** Load the goal's trend; re-created on a goal, window, or refresh change. */
    const loadTrend = useMemo(
        () => () => adminGetGoalTrend(goal, options),
        // refreshSignal is a dependency so each tick makes a new loader and reloads.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [goal, options, refreshSignal]
    );
    const trend = useLatestRead<ITrafficGoalTrend>(loadTrend);
    const dateFormatters = useTrendBucketFormatters(trend.data?.granularity);

    /**
     * Build the two grouped bar series from the loaded buckets, or none when
     * the goal had no events, so the chart shows its empty message instead of
     * a row of zero-height bars.
     */
    const series = useMemo<BarChartSeries[]>(() => {
        const points = trend.data?.series ?? [];
        const hasEvents = points.some(p => p.events > 0);
        return hasEvents
            ? [
                {
                    id: 'events',
                    label: 'Events',
                    color: 'var(--chart-color-1)',
                    legendValue: summary ? format(summary.events) : undefined,
                    data: points.map(p => ({ date: p.bucket, value: p.events }))
                },
                {
                    id: 'visitors',
                    label: 'Visitors',
                    color: 'var(--chart-color-2)',
                    legendValue: summary ? format(summary.visitors) : undefined,
                    data: points.map(p => ({ date: p.bucket, value: p.visitors }))
                }
            ]
            : [];
    }, [trend.data, summary, format]);

    const bucketLabel = trend.data?.granularity === 'hour' ? 'Per hour' : 'Per day';

    // A successful read is always zero-filled, one point per bucket, so a
    // series carrying no points at all means the read failed or ClickHouse is
    // absent. Say that rather than report a measured zero, which the event
    // count in the goals table above would contradict.
    const unavailable = trend.data !== null && trend.data.series.length === 0;

    return (
        <Panel title="Over time" titleAs="h3" meta={`${goal} · ${bucketLabel}`}>
            <PanelBody loading={trend.loading && trend.data === null} error={trend.error}>
                <BarChart
                    series={series}
                    height={220}
                    yAxisMin={0}
                    integerTicks
                    yAxisFormatter={(v) => format(v)}
                    {...dateFormatters}
                    emptyLabel={unavailable
                        ? 'The trend for this goal could not be read. ClickHouse may be unavailable.'
                        : 'No events for this goal in this window.'}
                />
            </PanelBody>
        </Panel>
    );
}
