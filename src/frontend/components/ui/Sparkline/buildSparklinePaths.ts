/**
 * @fileoverview Turns a sparkline's readings into SVG paths.
 *
 * Kept apart from the component so the scaling can be tested without
 * rendering. Coordinates are in a 100 by 100 box that the component stretches
 * to its real size, so nothing here needs to know the width, and the server
 * and the browser produce the same paths.
 */

import type { ISparklinePoint } from '@/types';

/** Side of the square box the paths are drawn in. */
export const SPARKLINE_BOX = 100;

/**
 * Space left above the highest reading and below the lowest, in box units, so
 * the line's thickness is not cut off at either edge.
 */
const VERTICAL_INSET = 8;

/** Everything the component draws for one set of readings. */
export interface ISparklinePaths {
    /** The line through every reading. */
    line: string;

    /** The line closed down to the bottom of the box, for the shading under it. */
    area: string;

    /** Where the last reading sits, in box units, which the component marks with a dot. */
    end: { x: number; y: number };
}

/**
 * Scale readings to the box and build the paths.
 *
 * The vertical scale runs from the lowest reading to the highest rather than
 * from zero, because the changes a sparkline is used for are often a percent
 * or two and would otherwise be a flat line. Readings that are all equal are
 * drawn through the middle instead of being divided by a zero range.
 *
 * @param points - Readings in ascending `x` order.
 * @returns The paths, or null when there are fewer than two readings or they
 *   all share one position, since no line can be drawn.
 */
export function buildSparklinePaths(points: ISparklinePoint[]): ISparklinePaths | null {
    let paths: ISparklinePaths | null = null;
    const first = points[0];
    const last = points[points.length - 1];

    if (points.length >= 2 && last.x > first.x) {
        const values = points.map(point => point.value);
        const low = Math.min(...values);
        const range = Math.max(...values) - low;
        const innerHeight = SPARKLINE_BOX - VERTICAL_INSET * 2;

        /** Place one reading in the box, with larger values nearer the top. */
        const place = (point: ISparklinePoint): { x: number; y: number } => ({
            x: round(((point.x - first.x) / (last.x - first.x)) * SPARKLINE_BOX),
            y: round(range > 0
                ? VERTICAL_INSET + (1 - (point.value - low) / range) * innerHeight
                : SPARKLINE_BOX / 2)
        });

        const placed = points.map(place);
        const line = placed.map(({ x, y }, index) => `${index === 0 ? 'M' : 'L'}${x} ${y}`).join('');
        paths = {
            line,
            area: `${line}L${SPARKLINE_BOX} ${SPARKLINE_BOX}L0 ${SPARKLINE_BOX}Z`,
            end: placed[placed.length - 1]
        };
    }

    return paths;
}

/**
 * Keep coordinates to two decimals, because the paths are written into the
 * server HTML and full precision would several times their size for a
 * difference nobody can see.
 */
function round(value: number): number {
    return Math.round(value * 100) / 100;
}
