/**
 * Published props contract for the `Sparkline` exposed to plugins on
 * `context.charts.Sparkline`.
 *
 * Declared here rather than beside the component so core and plugins share one
 * copy of the shape. See `ISkeletonProps` for why a second hand-written copy is
 * avoided.
 */
import type { ISparklinePoint } from './ISparklinePoint.js';

/**
 * The `Sparkline` surface published to plugins.
 *
 * A sparkline shows the shape of a change beside the figure it belongs to. It
 * draws no axis, label, or tooltip, and its vertical scale runs from the
 * lowest reading to the highest, so the caller must print the range or the
 * change in text. Without that, a move of one percent looks as large as a
 * move of fifty. Use `LineChart` when a reader needs to read values off the
 * chart itself.
 */
export interface ISparklineProps {
    /** Readings in ascending `x` order. Fewer than two draw nothing, because one reading has no shape. */
    points: ISparklinePoint[];

    /** Accessible name, which should state what the line shows, since a screen reader gets nothing else from it. */
    label: string;

    /** Extra class on the outer element, for a caller that needs a different height or spacing. */
    className?: string;
}
