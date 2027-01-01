/**
 * Sparkline — a miniature line chart with no axes, labels, or tooltip.
 *
 * `LineChart` always reserves room for its axes and their labels, so at the
 * height of a few text lines almost nothing is left for the line. This draws
 * the shape of a change alone, for use beside the figure it belongs to. The
 * vertical scale is zoomed to the readings, so the caller must print the range
 * or the change in text.
 *
 * It holds no state and measures nothing. The drawing is stretched to the
 * width of its container by the browser, so the server HTML is already right
 * at every width and nothing moves after the page loads.
 *
 * Published to plugins on `context.charts` because it is a data
 * visualization; it lives under `components/ui` because the legacy
 * `features/charts` directory takes no new work.
 *
 * @module components/ui/Sparkline
 */

import type { ISparklineProps } from '@/types';
import { cn } from '../../../lib/cn';
import { buildSparklinePaths, SPARKLINE_BOX } from './buildSparklinePaths';
import styles from './Sparkline.module.scss';

/**
 * Render the sparkline.
 *
 * The dot marking the newest reading is an HTML element placed over the
 * drawing rather than an SVG circle, because the drawing is stretched and a
 * circle inside it would become an oval.
 *
 * @param props - Readings, accessible label, and optional class, as described
 *        on `ISparklineProps`.
 * @returns The chart, or null when there are too few readings to draw a line,
 *          so a caller can render it unconditionally.
 *
 * @example
 * ```tsx
 * <Sparkline label="TRX staked for energy over 30 days" points={[{ x: 0, value: 18.6 }, { x: 1, value: 18.7 }]} />
 * ```
 */
export function Sparkline({ points, label, className }: ISparklineProps) {
    const paths = buildSparklinePaths(points);

    return paths === null ? null : (
        <div className={cn(styles.sparkline, className)} role="img" aria-label={label}>
            <svg
                className={styles.drawing}
                viewBox={`0 0 ${SPARKLINE_BOX} ${SPARKLINE_BOX}`}
                preserveAspectRatio="none"
                aria-hidden="true"
                focusable="false"
            >
                <path className={styles.area} d={paths.area} />
                <path className={styles.line} d={paths.line} />
            </svg>
            <span
                className={styles.end}
                style={{ left: `${paths.end.x}%`, top: `${paths.end.y}%` }}
                aria-hidden="true"
            />
        </div>
    );
}
