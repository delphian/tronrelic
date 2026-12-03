/**
 * @fileoverview The counterparty check's tag source over the `'address-tags'` registry service.
 *
 * Resolved on each call because the address-tags module publishes after the
 * tools module initializes. Only active assignments count: a tag whose every
 * source has withdrawn it no longer says anything about the address.
 */

import type { IAddressTagService, IServiceRegistry, ISystemLogService } from '@/types';
import type { ICounterpartyTagSource } from './ICounterpartyTagSource.js';

/**
 * Reads active address tags through the service registry.
 */
export class RegistryCounterpartyTagSource implements ICounterpartyTagSource {
    /**
     * @param serviceRegistry - Registry the `'address-tags'` service is published on.
     * @param logger - Logger for a failed lookup, which the check reports as not checked.
     */
    constructor(
        private readonly serviceRegistry: IServiceRegistry,
        private readonly logger: ISystemLogService
    ) {}

    /**
     * Look the addresses up in one query.
     *
     * @param addresses - Base58 addresses; duplicates are dropped before the query.
     * @returns Tags by address, or null when the service is missing or failed.
     */
    async getActiveTags(addresses: readonly string[]): Promise<Record<string, string[]> | null> {
        const service = this.serviceRegistry.get<IAddressTagService>('address-tags');
        let result: Record<string, string[]> | null = null;
        if (service) {
            const unique = [...new Set(addresses)];
            try {
                const tags: Record<string, string[]> = {};
                if (unique.length > 0) {
                    for (const record of await service.getTagsByAddresses(unique)) {
                        if (record.active) {
                            (tags[record.address] ??= []).push(record.tag);
                        }
                    }
                }
                result = tags;
            } catch (error) {
                this.logger.warn({ error, addresses: unique.length }, 'Counterparty check could not read address tags');
            }
        }
        return result;
    }
}
