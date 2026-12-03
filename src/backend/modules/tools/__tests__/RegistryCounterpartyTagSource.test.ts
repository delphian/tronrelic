/// <reference types="vitest" />

/**
 * @fileoverview Unit tests for the counterparty check's tag source.
 *
 * A busy address has up to 2,000 contacts plus its traced addresses, more than
 * the address-tags service accepts in one call. A lookup sent as one call was
 * refused whole, and the warning tags, direct dealings, and money-trail
 * signals all read as not checked. These tests pin that the lookup is split
 * into accepted batches and that a tag found in a late batch still counts.
 */

import { describe, it, expect, vi } from 'vitest';
import { ADDRESS_TAG_BATCH_LIMIT, type IAddressTag, type IAddressTagService, type ISystemLogService } from '@/types';
import { RegistryCounterpartyTagSource } from '../services/RegistryCounterpartyTagSource.js';
import { createMockServiceRegistry } from '../../../tests/vitest/mocks/service-registry.js';

/** A logger stub whose calls the tests can inspect. */
function createLogger(): ISystemLogService {
    return { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), child: vi.fn() } as unknown as ISystemLogService;
}

/**
 * A distinct placeholder address for position `index`, since the fake service
 * only compares strings.
 *
 * @param index - Position in the generated list.
 * @returns An address-like string unique to that position.
 */
function addressAt(index: number): string {
    return `T${String(index).padStart(33, '0')}`;
}

/**
 * A tag assignment on one address.
 *
 * @param address - The tagged address.
 * @param tag - The tag text.
 * @param active - Whether any claim still holds the tag.
 * @returns The record.
 */
function assignment(address: string, tag: string, active: boolean): IAddressTag {
    return {
        address,
        tag,
        createdAt: new Date('2026-12-01T00:00:00Z'),
        updatedAt: new Date('2026-12-01T00:00:00Z'),
        manual: false,
        active,
        sources: []
    };
}

/**
 * A fake address-tags service that refuses an oversized batch the way the real
 * one does, and answers from a fixed set of assignments.
 *
 * @param records - Every assignment the fake holds.
 * @returns The fake and its lookup spy.
 */
function createTagService(records: IAddressTag[]) {
    const getTagsByAddresses = vi.fn(async (addresses: string[]) => {
        if (addresses.length > ADDRESS_TAG_BATCH_LIMIT) {
            throw new Error(`Batch exceeds ${ADDRESS_TAG_BATCH_LIMIT} addresses`);
        }
        const asked = new Set(addresses);
        return records.filter(record => asked.has(record.address));
    });
    return { service: { getTagsByAddresses } as unknown as IAddressTagService, getTagsByAddresses };
}

describe('RegistryCounterpartyTagSource', () => {
    it('tags more addresses than one service call accepts, in accepted batches', async () => {
        const addresses = Array.from({ length: 2_500 }, (_, index) => addressAt(index));
        const flagged = addresses[2_400];
        const { service, getTagsByAddresses } = createTagService([
            assignment(flagged, 'ofac:sdn', true),
            assignment(addresses[10], 'usdt:frozen', false)
        ]);
        const logger = createLogger();
        const source = new RegistryCounterpartyTagSource(createMockServiceRegistry({ 'address-tags': service }), logger);

        const result = await source.getActiveTags(addresses);

        expect(getTagsByAddresses).toHaveBeenCalledTimes(3);
        for (const [batch] of getTagsByAddresses.mock.calls) {
            expect(batch.length).toBeLessThanOrEqual(ADDRESS_TAG_BATCH_LIMIT);
        }
        // The withdrawn freeze is left out; the sanctions tag from the last batch is kept.
        expect(result).toEqual({ [flagged]: ['ofac:sdn'] });
        expect(logger.warn).not.toHaveBeenCalled();
    });

    it('drops duplicates before batching, so repeats do not push a list over the limit', async () => {
        const addresses = Array.from({ length: ADDRESS_TAG_BATCH_LIMIT }, (_, index) => addressAt(index));
        const { service, getTagsByAddresses } = createTagService([]);
        const source = new RegistryCounterpartyTagSource(createMockServiceRegistry({ 'address-tags': service }), createLogger());

        const result = await source.getActiveTags([...addresses, ...addresses]);

        expect(getTagsByAddresses).toHaveBeenCalledTimes(1);
        expect(result).toEqual({});
    });

    it('answers null when a batch fails, so the check reports the tags as not checked', async () => {
        const getTagsByAddresses = vi.fn(async () => {
            throw new Error('connection lost');
        });
        const logger = createLogger();
        const source = new RegistryCounterpartyTagSource(
            createMockServiceRegistry({ 'address-tags': { getTagsByAddresses } }),
            logger
        );

        const result = await source.getActiveTags([addressAt(1)]);

        expect(result).toBeNull();
        expect(logger.warn).toHaveBeenCalled();
    });
});
