/**
 * @fileoverview Tests for `SanctionsService`: the defaults before anything is
 * saved, list validation and normalization, cache invalidation on save, the
 * audit log entry, and reading the two headers from a request.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { REGION_HEADER } from '@/types';
import { createMockDatabaseService } from '../../../tests/vitest/mocks/database-service.js';
import { SanctionsService } from '../services/sanctions.service.js';
import { SanctionsValidationError } from '../services/sanctions-errors.js';

/**
 * Build a fresh service over an empty mock database.
 *
 * @returns The service and its logger spies.
 */
function createService() {
    SanctionsService.resetForTests();
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), child: vi.fn() } as any;
    SanctionsService.setDependencies({ database: createMockDatabaseService(), logger });
    return { service: SanctionsService.getInstance(), logger };
}

describe('SanctionsService', () => {
    beforeEach(() => {
        SanctionsService.resetForTests();
    });

    it('starts switched off with the OFAC embargo lists and unknown locations allowed, so deploying it restricts nobody', async () => {
        const { service } = createService();
        expect(await service.getPublicConfig()).toEqual({
            enabled: false,
            restrictUnknownLocation: false,
            countries: ['CU', 'IR', 'KP'],
            regions: ['UA-09', 'UA-14', 'UA-40', 'UA-43']
        });
        expect((await service.resolveLocation('IR', null)).restricted).toBe(false);
    });

    it('normalizes, de-duplicates, and sorts saved lists, and serves them on the next read', async () => {
        const { service } = createService();
        await service.getPublicConfig();
        await service.updateSettings({ enabled: true, countries: [' ir', 'CU', 'cu'], regions: ['ua-43 ', 'RU-CR'] }, 'admin-1');
        const config = await service.getPublicConfig();
        expect(config.countries).toEqual(['CU', 'IR']);
        expect(config.regions).toEqual(['RU-CR', 'UA-43']);
        const settings = await service.getSettings();
        expect(settings.updatedBy).toBe('admin-1');
        expect(settings.updatedAt).not.toBeNull();
    });

    it('logs every save as a warning with the codes added and removed', async () => {
        const { service, logger } = createService();
        await service.updateSettings({ enabled: true, countries: ['IR', 'SY'] }, 'admin-1');
        expect(logger.warn).toHaveBeenCalledWith(
            expect.objectContaining({ actor: 'admin-1', countries: { added: ['SY'], removed: ['CU', 'KP'] } }),
            'Sanctions location check switched on'
        );
    });

    it('refuses malformed codes, sentinels, non-lists, and a non-boolean switch', async () => {
        const { service } = createService();
        await expect(service.updateSettings({ countries: ['IRN'] }, 'a')).rejects.toBeInstanceOf(SanctionsValidationError);
        await expect(service.updateSettings({ countries: ['XX'] }, 'a')).rejects.toBeInstanceOf(SanctionsValidationError);
        await expect(service.updateSettings({ regions: ['43'] }, 'a')).rejects.toBeInstanceOf(SanctionsValidationError);
        await expect(service.updateSettings({ regions: 'UA-43' as unknown as string[] }, 'a')).rejects.toBeInstanceOf(SanctionsValidationError);
        await expect(service.updateSettings({ enabled: 'true' as unknown as boolean }, 'a')).rejects.toBeInstanceOf(SanctionsValidationError);
    });

    it('starts logging list matches with the shipped window and ceiling, and saves changes to them', async () => {
        const { service } = createService();
        expect(await service.getLogSettings()).toEqual({ logRestrictedRequests: true, logWindowMinutes: 60, logMaxPerHour: 50 });
        await service.updateSettings({ logRestrictedRequests: false, logWindowMinutes: 15, logMaxPerHour: 5 }, 'admin-1');
        expect(await service.getLogSettings()).toEqual({ logRestrictedRequests: false, logWindowMinutes: 15, logMaxPerHour: 5 });
    });

    /**
     * Guards the main switch: a save writing the whole document carried the
     * values it read back to the database, so an overlapping logging save
     * could switch screening off again.
     */
    it('writes only the submitted fields, so a logging save cannot undo a concurrent switch save', async () => {
        const { service } = createService();
        await Promise.all([
            service.updateSettings({ enabled: true }, 'admin-1'),
            service.updateSettings({ logWindowMinutes: 15 }, 'admin-2')
        ]);
        const settings = await service.getSettings();
        expect(settings.enabled).toBe(true);
        expect(settings.logWindowMinutes).toBe(15);
    });

    it('refuses a logging window or ceiling that is fractional, out of range, or not a number', async () => {
        const { service } = createService();
        await expect(service.updateSettings({ logWindowMinutes: 0 }, 'a')).rejects.toBeInstanceOf(SanctionsValidationError);
        await expect(service.updateSettings({ logWindowMinutes: 1441 }, 'a')).rejects.toBeInstanceOf(SanctionsValidationError);
        await expect(service.updateSettings({ logMaxPerHour: 2.5 }, 'a')).rejects.toBeInstanceOf(SanctionsValidationError);
        await expect(service.updateSettings({ logMaxPerHour: '10' as unknown as number }, 'a')).rejects.toBeInstanceOf(SanctionsValidationError);
        await expect(service.updateSettings({ logRestrictedRequests: 1 as unknown as boolean }, 'a')).rejects.toBeInstanceOf(SanctionsValidationError);
    });

    it('resolveRequest() reads cf-ipcountry and the region header from the request', async () => {
        const { service } = createService();
        await service.updateSettings({ enabled: true }, 'admin-1');
        const state = await service.resolveRequest({ headers: { 'cf-ipcountry': 'UA', [REGION_HEADER]: '43' } });
        expect(state).toEqual({ restricted: true, reason: 'region', matched: 'UA-43', country: 'UA', region: 'UA-43' });
        const kyiv = await service.resolveRequest({ headers: { 'cf-ipcountry': 'UA', [REGION_HEADER]: '30' } });
        expect(kyiv.restricted).toBe(false);
    });
});
