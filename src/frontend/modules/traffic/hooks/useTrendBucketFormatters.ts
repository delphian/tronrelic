'use client';

/**
 * @fileoverview Date labels for the traffic trend charts that keep a day
 * bucket on the date it was counted under.
 *
 * The backend groups a daily trend by UTC date and sends each bucket as
 * `YYYY-MM-DD`. The charts parse that as UTC midnight and, by default, label
 * it in the browser's time zone, so an operator west of UTC saw every day's
 * counts under the previous day's date. A day bucket is a calendar date rather
 * than an instant, so its label is written in UTC. An hour bucket is a real
 * instant, so it keeps the charts' default local-time labels.
 *
 * The Analytics, Redirects, and Goals charts sit on the same page over the
 * same window, and all three label through this hook so they agree on the date.
 */

import { useEffect, useState } from 'react';

/** The bucket sizes the traffic trend reads return. */
type TrendGranularity = 'hour' | 'day';

/**
 * Chart date formatter props for one trend. Both are undefined for an hourly
 * trend, which leaves the chart on its default local-time labels.
 */
export interface ITrendBucketFormatters {
    /** Axis tick label for a bucket. */
    xAxisFormatter?: (value: Date) => string;
    /** Tooltip heading for a hovered bucket. */
    tooltipDateFormatter?: (value: Date) => string;
}

/** Write a day bucket's UTC date the same way on every runtime, for the server and hydration renders. */
function formatDayDeterministic(value: Date): string {
    return value.toLocaleDateString('en-US', { timeZone: 'UTC' });
}

/** Write a day bucket's UTC date in the visitor's locale, once hydration is over. */
function formatDayLocal(value: Date): string {
    return value.toLocaleDateString(undefined, { timeZone: 'UTC' });
}

/**
 * Get the date formatters a traffic trend chart should pass for its bucket
 * size.
 *
 * Until the component mounts, day labels are written in en-US so the server
 * render and the first browser render agree, as the charts' own default
 * formatter does. After mount they follow the visitor's locale, still in UTC.
 *
 * @param granularity - The trend's bucket size, or undefined before the trend
 *   has loaded, which leaves the chart defaults in place.
 * @returns Formatters to spread onto `BarChart` or `LineChart`.
 */
export function useTrendBucketFormatters(granularity: TrendGranularity | undefined): ITrendBucketFormatters {
    const [hasMounted, setHasMounted] = useState(false);

    useEffect(() => {
        setHasMounted(true);
    }, []);

    let formatters: ITrendBucketFormatters = {};
    if (granularity === 'day') {
        const formatDay = hasMounted ? formatDayLocal : formatDayDeterministic;
        formatters = { xAxisFormatter: formatDay, tooltipDateFormatter: formatDay };
    }
    return formatters;
}
