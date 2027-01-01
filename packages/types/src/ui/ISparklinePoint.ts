/**
 * One reading on a `Sparkline`, the miniature line chart published to plugins
 * on `context.charts.Sparkline`.
 */

/**
 * A reading and where it sits along the horizontal axis.
 *
 * The position is a number rather than a place in the list, so a missing
 * reading leaves a wider step between its neighbours instead of silently
 * shortening the chart.
 */
export interface ISparklinePoint {
    /** Position along the horizontal axis, such as a time in milliseconds. Any unit works, because only the distances between points matter. */
    x: number;

    /** The reading. */
    value: number;
}
