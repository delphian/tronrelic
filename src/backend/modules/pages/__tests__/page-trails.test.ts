/// <reference types="vitest" />

/**
 * @fileoverview Tests for the wrapper that reads and writes a page's place
 * without ever failing its caller.
 *
 * A trail and a place under a root are additions to a page. These tests pin
 * that a page structure failure never reaches the code serving, reviewing, or
 * creating the page, and that the wrapper can be built before the structure
 * it reads exists.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { PageTrails, PLACE_NOWHERE } from '../services/page-trails.js';
import type { IPageTrailsStructureAccess } from '../services/page-trails.js';

describe('PageTrails', () => {
    let logger: any;
    let structure: {
        getTrail: ReturnType<typeof vi.fn<IPageTrailsStructureAccess['getTrail']>>;
        placeUnderRoot: ReturnType<typeof vi.fn<IPageTrailsStructureAccess['placeUnderRoot']>>;
    };

    beforeEach(() => {
        logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
        structure = {
            getTrail: vi.fn<IPageTrailsStructureAccess['getTrail']>(async () => [{ label: 'Articles', url: '/articles' }]),
            placeUnderRoot: vi.fn<IPageTrailsStructureAccess['placeUnderRoot']>(async () => ({ label: 'Tools', url: '/tools' }))
        };
    });

    /**
     * The page service receives the wrapper before the page structure is
     * configured, because the structure reads pages through the page service.
     */
    it('asks for the page structure on each call, not when it is built', async () => {
        const resolveStructure = vi.fn(() => structure);
        const trails = new PageTrails(resolveStructure, logger);

        expect(resolveStructure).not.toHaveBeenCalled();

        await trails.resolve('page-1');
        await trails.place('/tools', 'page-1');

        expect(resolveStructure).toHaveBeenCalledTimes(2);
    });

    it('reads a page trail from the structure', async () => {
        const trails = new PageTrails(() => structure, logger);

        expect(await trails.resolve('page-1')).toEqual([{ label: 'Articles', url: '/articles' }]);
        expect(structure.getTrail).toHaveBeenCalledWith('page-1');
    });

    it('answers an empty trail and logs when the structure cannot be read', async () => {
        structure.getTrail.mockRejectedValue(new Error('connection lost'));
        const trails = new PageTrails(() => structure, logger);

        expect(await trails.resolve('page-1')).toEqual([]);
        expect(logger.error).toHaveBeenCalled();
    });

    it('places a page under the named root and reports it', async () => {
        const trails = new PageTrails(() => structure, logger);

        expect(await trails.place('/tools', 'page-1')).toEqual({ label: 'Tools', url: '/tools' });
        expect(structure.placeUnderRoot).toHaveBeenCalledWith('/tools', 'page-1');
    });

    /**
     * The page exists by the time it is placed, so a failure here must be
     * reported as "not placed" and not thrown into the code that created it.
     */
    it('answers null and logs when the placement fails', async () => {
        structure.placeUnderRoot.mockRejectedValue(new Error('connection lost'));
        const trails = new PageTrails(() => structure, logger);

        expect(await trails.place('/tools', 'page-1')).toBeNull();
        expect(logger.error).toHaveBeenCalled();
    });

    /** Before `init()` has configured the structure, resolving it throws. */
    it('treats a structure that is not configured yet as a failure, not a crash', async () => {
        const trails = new PageTrails(() => { throw new Error('not configured'); }, logger);

        expect(await trails.resolve('page-1')).toEqual([]);
        expect(await trails.place('/tools', 'page-1')).toBeNull();
    });
});

describe('PLACE_NOWHERE', () => {
    it('knows no roots and places nothing', async () => {
        expect(await PLACE_NOWHERE.resolve('page-1')).toEqual([]);
        expect(await PLACE_NOWHERE.place('/tools', 'page-1')).toBeNull();
    });
});
