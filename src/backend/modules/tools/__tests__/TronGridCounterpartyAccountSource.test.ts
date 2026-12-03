/// <reference types="vitest" />

/**
 * @fileoverview Unit tests for translating TronGrid's account record into
 * the counterparty check's account facts.
 *
 * TronGrid answers `{}` for an address with no account and leaves fields out
 * rather than sending zero, so each case below is a shape the live API
 * returns. Reading `{}` as a failed call, or a missing owner permission as an
 * account with no keys, would grade a safe address as dangerous.
 */

import { describe, it, expect, vi } from 'vitest';
import { TronGridCounterpartyAccountSource } from '../services/TronGridCounterpartyAccountSource.js';

const ADDRESS = 'TTargetAddress';

/**
 * Build a source over a client that answers with the given record.
 *
 * @param account - What `getAccount` resolves to.
 * @returns The source under test.
 */
function sourceReturning(account: unknown): TronGridCounterpartyAccountSource {
    return new TronGridCounterpartyAccountSource({ getAccount: vi.fn().mockResolvedValue(account) });
}

describe('TronGridCounterpartyAccountSource', () => {
    it('reads an empty record as an address that was never activated', async () => {
        expect(await sourceReturning({}).getAccountFacts(ADDRESS)).toEqual({ exists: false, contract: false, owner: null });
    });

    it('reports a failed call as null, not as an unactivated address', async () => {
        expect(await sourceReturning(null).getAccountFacts(ADDRESS)).toBeNull();
    });

    it('marks a deployed contract', async () => {
        const facts = await sourceReturning({ address: ADDRESS, type: 'Contract' }).getAccountFacts(ADDRESS);

        expect(facts?.contract).toBe(true);
    });

    it('passes the creation time through only when it is set', async () => {
        const dated = await sourceReturning({ address: ADDRESS, create_time: 1_700_000_000_000 }).getAccountFacts(ADDRESS);
        const undated = await sourceReturning({ address: ADDRESS, create_time: 0 }).getAccountFacts(ADDRESS);

        expect(dated?.createdAtMs).toBe(1_700_000_000_000);
        expect(undated && 'createdAtMs' in undated).toBe(false);
    });

    it('turns the owner permission\'s numbers into decimal text, with a threshold of 1 when left out', async () => {
        const facts = await sourceReturning({
            address: ADDRESS,
            owner_permission: { keys: [{ address: ADDRESS, weight: 1 }, { address: 'TCoSigner', weight: 2 }] }
        }).getAccountFacts(ADDRESS);

        expect(facts?.owner).toEqual({ threshold: '1', keys: [{ address: ADDRESS, weight: '1' }, { address: 'TCoSigner', weight: '2' }] });
    });

    it('leaves the owner null when the record has no owner permission', async () => {
        const facts = await sourceReturning({ address: ADDRESS, balance: 5 }).getAccountFacts(ADDRESS);

        expect(facts).toEqual({ exists: true, contract: false, owner: null });
    });
});
