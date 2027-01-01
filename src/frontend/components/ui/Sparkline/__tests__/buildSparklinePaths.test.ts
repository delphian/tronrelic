/**
 * Tests for the sparkline's scaling, which decides where each reading lands
 * in the drawing and when there is nothing to draw.
 */

import { describe, expect, it } from 'vitest';
import { buildSparklinePaths } from '../buildSparklinePaths';

describe('buildSparklinePaths', () => {
    it('puts the lowest reading at the bottom and the highest at the top, inside the inset', () => {
        const paths = buildSparklinePaths([{ x: 0, value: 10 }, { x: 1, value: 20 }]);

        expect(paths?.line).toBe('M0 92L100 8');
        expect(paths?.end).toEqual({ x: 100, y: 8 });
    });

    it('spaces readings by position, so a missing one leaves a wider step', () => {
        const paths = buildSparklinePaths([{ x: 0, value: 1 }, { x: 1, value: 2 }, { x: 4, value: 1 }]);

        expect(paths?.line).toBe('M0 92L25 8L100 92');
    });

    it('draws equal readings through the middle', () => {
        expect(buildSparklinePaths([{ x: 0, value: 5 }, { x: 1, value: 5 }])?.line).toBe('M0 50L100 50');
    });

    it('returns null when no line can be drawn', () => {
        expect(buildSparklinePaths([])).toBeNull();
        expect(buildSparklinePaths([{ x: 0, value: 5 }])).toBeNull();
        expect(buildSparklinePaths([{ x: 3, value: 5 }, { x: 3, value: 6 }])).toBeNull();
    });
});
