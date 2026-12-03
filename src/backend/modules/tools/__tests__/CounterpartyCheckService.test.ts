/// <reference types="vitest" />

/**
 * @fileoverview Unit tests for the service that runs a counterparty check.
 *
 * The grading rules have their own tests. These cover what the service
 * decides: which reads a signed-out visitor gets, whose quota the chain reads
 * are charged to, which way value is traced, that a read which throws becomes
 * a `not-checked` signal instead of failing the check, and that the TronScan
 * switch stops the call.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
    COUNTERPARTY_SIGNAL_ORDER,
    type ICounterpartyChainReader,
    type ISystemLogService
} from '@/types';
import { CounterpartyCheckService } from '../services/CounterpartyCheckService.js';
import { CounterpartyCheckSettingsStore } from '../services/CounterpartyCheckSettingsStore.js';
import { CounterpartySignalGrader } from '../services/CounterpartySignalGrader.js';
import type { ICounterpartyAccountSource } from '../services/ICounterpartyAccountSource.js';
import type { ICounterpartySecuritySource } from '../services/ICounterpartySecuritySource.js';
import type { ICounterpartyTagSource } from '../services/ICounterpartyTagSource.js';
import { createMockDatabaseService } from '../../../tests/vitest/mocks/database-service.js';

const TARGET = 'TTargetAddress';
const CONTACT = 'TContactAddress';
const NOW = Date.UTC(2026, 11, 1);

/** A logger stub whose calls the tests can inspect. */
function createLogger(): ISystemLogService {
    return { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), child: vi.fn() } as unknown as ISystemLogService;
}

describe('CounterpartyCheckService', () => {
    let accounts: { getAccountFacts: ReturnType<typeof vi.fn> };
    let security: { getAccountSecurity: ReturnType<typeof vi.fn>; getStatus: ReturnType<typeof vi.fn> };
    let tags: { getActiveTags: ReturnType<typeof vi.fn> };
    let chain: {
        retentionDays: number;
        contacts: ReturnType<typeof vi.fn>;
        flow: ReturnType<typeof vi.fn>;
        lookalikes: ReturnType<typeof vi.fn>;
        permissionChanges: ReturnType<typeof vi.fn>;
    };
    let settings: CounterpartyCheckSettingsStore;
    let logger: ISystemLogService;
    let service: CounterpartyCheckService;

    beforeEach(() => {
        accounts = {
            getAccountFacts: vi.fn().mockResolvedValue({ exists: true, contract: false, createdAtMs: NOW - 400 * 86_400_000, owner: null })
        };
        security = {
            getAccountSecurity: vi.fn().mockResolvedValue({
                status: 'ok',
                security: { blacklisted: false, fraudTransactions: false, fraudTokenCreator: false, spamMemos: false }
            }),
            getStatus: vi.fn().mockResolvedValue({ vendorEnabled: true, keyConfigured: false })
        };
        tags = { getActiveTags: vi.fn().mockResolvedValue({}) };
        chain = {
            retentionDays: 21,
            contacts: vi.fn().mockResolvedValue({
                status: 'ok',
                data: { contacts: [{ address: CONTACT, sent: 1, received: 1, valueSent: 1, valueReceived: 1 }], total: 1, windowDays: 21 }
            }),
            flow: vi.fn().mockResolvedValue({ status: 'ok', data: { nodes: [], windowHours: 72, complete: true } }),
            lookalikes: vi.fn().mockResolvedValue({ status: 'ok', data: [] }),
            permissionChanges: vi.fn().mockResolvedValue({
                status: 'ok',
                data: { updates: 0, lastChangeAt: null, lastOwnerControl: null, windowDays: 21 }
            })
        };
        settings = new CounterpartyCheckSettingsStore(createMockDatabaseService());
        logger = createLogger();
        service = new CounterpartyCheckService({
            accounts: accounts as ICounterpartyAccountSource,
            security: security as ICounterpartySecuritySource,
            tags: tags as ICounterpartyTagSource,
            chain: chain as unknown as ICounterpartyChainReader,
            settings,
            grader: new CounterpartySignalGrader(),
            logger,
            now: () => NOW
        });
    });

    /**
     * Chain reads spend ClickHouse time and TronScan calls spend the
     * deployment's API key, so a signed-out visitor must cause neither.
     */
    it('gives a signed-out visitor the reduced check, with no chain reads and no TronScan call', async () => {
        const result = await service.check({ address: TARGET, direction: 'send', userId: null });

        expect(chain.contacts).not.toHaveBeenCalled();
        expect(chain.flow).not.toHaveBeenCalled();
        expect(chain.permissionChanges).not.toHaveBeenCalled();
        expect(security.getAccountSecurity).not.toHaveBeenCalled();
        expect(result.signedIn).toBe(false);
        const withheld = result.signals.filter(signal => signal.notCheckedReason === 'sign-in').map(signal => signal.id);
        expect(withheld.sort()).toEqual(['control', 'direct-exposure', 'flow-exposure', 'impersonation', 'permission-changes', 'tronscan']);
        expect(result.verdict).toBe('clear');
    });

    it('charges a signed-in visitor\'s chain reads to their own user id', async () => {
        await service.check({ address: TARGET, direction: 'send', userId: 'user-1' });

        expect(chain.contacts).toHaveBeenCalledWith({ address: TARGET, quotaKey: 'user-1' });
        expect(chain.lookalikes).toHaveBeenCalledWith({ address: TARGET, quotaKey: 'user-1' }, [CONTACT]);
    });

    it('traces where value goes for a send and where it came from for a receive', async () => {
        await service.check({ address: TARGET, direction: 'send', userId: 'user-1' });
        await service.check({ address: TARGET, direction: 'receive', userId: 'user-1' });

        expect(chain.flow.mock.calls.map(call => call[1])).toEqual(['forward', 'backward']);
    });

    it('tags the target, its contacts, and the traced addresses in one lookup', async () => {
        chain.flow.mockResolvedValue({ status: 'ok', data: { nodes: [{ address: 'TTraced', hops: 2, asset: 'trx' }], windowHours: 72, complete: true } });

        await service.check({ address: TARGET, direction: 'send', userId: 'user-1' });

        expect(tags.getActiveTags).toHaveBeenCalledTimes(1);
        expect(tags.getActiveTags).toHaveBeenCalledWith([TARGET, CONTACT, 'TTraced']);
    });

    it('orders the signals for the direction', async () => {
        const send = await service.check({ address: TARGET, direction: 'send', userId: 'user-1' });
        const receive = await service.check({ address: TARGET, direction: 'receive', userId: 'user-1' });

        expect(send.signals.map(signal => signal.id)).toEqual(COUNTERPARTY_SIGNAL_ORDER.send);
        expect(receive.signals.map(signal => signal.id)).toEqual(COUNTERPARTY_SIGNAL_ORDER.receive);
    });

    it('skips the lookalike search when the contacts could not be read', async () => {
        chain.contacts.mockResolvedValue({ status: 'error', reason: 'quota' });

        const result = await service.check({ address: TARGET, direction: 'send', userId: 'user-1' });

        expect(chain.lookalikes).not.toHaveBeenCalled();
        expect(result.signals.find(signal => signal.id === 'impersonation')?.notCheckedReason).toBe('quota');
    });

    /** A read that throws is unexpected; it must be logged and must not fail the whole check. */
    it('turns a chain read that throws into a failed signal and logs it', async () => {
        chain.permissionChanges.mockRejectedValue(new Error('no clickhouse-accounts service'));

        const result = await service.check({ address: TARGET, direction: 'send', userId: 'user-1' });

        expect(result.signals.find(signal => signal.id === 'permission-changes')?.notCheckedReason).toBe('failed');
        expect(logger.error).toHaveBeenCalled();
    });

    it('reports the account as not checked when the TronGrid lookup throws', async () => {
        accounts.getAccountFacts.mockRejectedValue(new Error('timeout'));

        const result = await service.check({ address: TARGET, direction: 'send', userId: null });

        expect(result.signals.find(signal => signal.id === 'account')?.notCheckedReason).toBe('unavailable');
    });

    it('does not call TronScan when the check\'s switch is off', async () => {
        await service.updateSettings({ tronScanEnabled: false });

        const result = await service.check({ address: TARGET, direction: 'send', userId: 'user-1' });

        expect(security.getAccountSecurity).not.toHaveBeenCalled();
        expect(result.signals.find(signal => signal.id === 'tronscan')?.notCheckedReason).toBe('disabled');
    });

    it('reports TronScan as unavailable when the call throws', async () => {
        security.getAccountSecurity.mockRejectedValue(new Error('502'));

        const result = await service.check({ address: TARGET, direction: 'send', userId: 'user-1' });

        expect(result.signals.find(signal => signal.id === 'tronscan')?.notCheckedReason).toBe('unavailable');
    });

    it('reports the settings with the vendor state for the admin page', async () => {
        const status = await service.updateSettings({ tronScanEnabled: false });

        expect(status).toEqual({ settings: { tronScanEnabled: false }, tronScanVendorEnabled: true, tronScanKeyConfigured: false });
        expect(await service.getAdminStatus()).toEqual(status);
    });
});
