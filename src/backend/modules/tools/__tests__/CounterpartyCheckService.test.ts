/// <reference types="vitest" />

/**
 * @fileoverview Unit tests for the service that runs a counterparty check.
 *
 * The grading rules have their own tests. These cover what the service
 * decides: which reads a signed-out visitor gets, whose quota the chain reads
 * are charged to, which way value is traced, that a read which throws becomes
 * a `not-checked` signal instead of failing the check, that the TronScan
 * switch stops the call, and when a report or an address's account record is
 * reused instead of read again.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
    COUNTERPARTY_SIGNAL_ORDER,
    type ICounterpartyChainReader,
    type ISystemLogService
} from '@/types';
import {
    COUNTERPARTY_ACCOUNT_TTL_MS,
    COUNTERPARTY_REPORT_TTL_MS,
    CounterpartyCheckService
} from '../services/CounterpartyCheckService.js';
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
    /** The service's clock, moved by the tests that cover how long an account record is reused. */
    let clock: number;

    beforeEach(() => {
        clock = NOW;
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
            now: () => clock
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

    /**
     * The account lookup is the check's one TronGrid call, on the request
     * queue live block sync shares. The record does not depend on the
     * direction or on whether the visitor is signed in, so a check in the
     * other direction by a signed-in visitor must reuse it too.
     */
    it('reuses an address\'s account record for five minutes and reads it again after that', async () => {
        await service.check({ address: TARGET, direction: 'send', userId: null });
        clock += COUNTERPARTY_ACCOUNT_TTL_MS - 1;
        const reused = await service.check({ address: TARGET, direction: 'receive', userId: 'user-1' });

        expect(accounts.getAccountFacts).toHaveBeenCalledTimes(1);
        expect(reused.signals.find(signal => signal.id === 'account')?.level).toBe('clear');

        clock += 1;
        await service.check({ address: TARGET, direction: 'send', userId: null });

        expect(accounts.getAccountFacts).toHaveBeenCalledTimes(2);
    });

    /**
     * A cached failure would report the account as `not-checked` to every
     * visitor for five minutes after TronGrid came back.
     */
    it('does not cache a failed account lookup', async () => {
        accounts.getAccountFacts.mockResolvedValueOnce(null);

        const failed = await service.check({ address: TARGET, direction: 'send', userId: null });
        const retried = await service.check({ address: TARGET, direction: 'send', userId: null });

        expect(failed.signals.find(signal => signal.id === 'account')?.notCheckedReason).toBe('unavailable');
        expect(retried.signals.find(signal => signal.id === 'account')?.level).toBe('clear');
        expect(accounts.getAccountFacts).toHaveBeenCalledTimes(2);
    });

    /** Serving one address's record for another would grade the wrong account. */
    it('keeps each address\'s account record apart', async () => {
        accounts.getAccountFacts.mockImplementation(
            /** Report the target as activated and every other address as never activated. */
            async (address: string) => ({ exists: address === TARGET, contract: false, owner: null })
        );

        const activated = await service.check({ address: TARGET, direction: 'send', userId: null });
        const neverActivated = await service.check({ address: CONTACT, direction: 'send', userId: null });

        expect(accounts.getAccountFacts.mock.calls.map(call => call[0])).toEqual([TARGET, CONTACT]);
        expect(activated.signals.find(signal => signal.id === 'account')?.level).toBe('clear');
        expect(neverActivated.signals.find(signal => signal.id === 'account')?.level).toBe('check');
    });

    /**
     * A page reload or a shared link must cost no read at all. `checkedAt`
     * stays the time the check ran, because the page shows it as the
     * report's age.
     */
    it('reuses a report for five minutes and runs the check again after that', async () => {
        const first = await service.check({ address: TARGET, direction: 'send', userId: 'user-1' });
        clock += COUNTERPARTY_REPORT_TTL_MS - 1;
        const reused = await service.check({ address: TARGET, direction: 'send', userId: 'user-1' });

        expect(reused).toEqual(first);
        expect(chain.contacts).toHaveBeenCalledTimes(1);
        expect(security.getAccountSecurity).toHaveBeenCalledTimes(1);
        expect(tags.getActiveTags).toHaveBeenCalledTimes(1);

        clock += 1;
        const fresh = await service.check({ address: TARGET, direction: 'send', userId: 'user-1' });

        expect(chain.contacts).toHaveBeenCalledTimes(2);
        expect(fresh.checkedAt).toBe(new Date(NOW + COUNTERPARTY_REPORT_TTL_MS).toISOString());
    });

    /** A report says nothing about the visitor, so the second visitor's quota is not spent. */
    it('gives a signed-in visitor the report another signed-in visitor\'s check produced', async () => {
        await service.check({ address: TARGET, direction: 'send', userId: 'user-1' });
        await service.check({ address: TARGET, direction: 'send', userId: 'user-2' });

        expect(chain.contacts).toHaveBeenCalledTimes(1);
        expect(chain.contacts).toHaveBeenCalledWith({ address: TARGET, quotaKey: 'user-1' });
    });

    /**
     * A reduced report given to a signed-in visitor would show sign-in
     * prompts for signals they are entitled to, and a full report given to a
     * signed-out visitor would hand out the reads their tier withholds.
     */
    it('keeps the signed-out report and the signed-in report apart', async () => {
        const signedOut = await service.check({ address: TARGET, direction: 'send', userId: null });
        const signedIn = await service.check({ address: TARGET, direction: 'send', userId: 'user-1' });
        const signedOutAgain = await service.check({ address: TARGET, direction: 'send', userId: null });

        expect(signedOut.signedIn).toBe(false);
        expect(signedIn.signedIn).toBe(true);
        expect(signedIn.signals.some(signal => signal.notCheckedReason === 'sign-in')).toBe(false);
        expect(signedOutAgain).toEqual(signedOut);
    });

    /** One visitor's used-up quota must not be served to the next visitor. */
    it('does not reuse a report in which a read failed', async () => {
        chain.contacts.mockResolvedValueOnce({ status: 'error', reason: 'quota' });

        const failed = await service.check({ address: TARGET, direction: 'send', userId: 'user-1' });
        const next = await service.check({ address: TARGET, direction: 'send', userId: 'user-2' });

        expect(failed.signals.find(signal => signal.id === 'direct-exposure')?.notCheckedReason).toBe('quota');
        expect(next.signals.find(signal => signal.id === 'direct-exposure')?.level).toBe('clear');
        expect(chain.contacts).toHaveBeenCalledTimes(2);
    });

    /**
     * A read limit can stop the trace after it has already found a flagged
     * address, which leaves the signal `check` rather than `not-checked`, so
     * the settled-reason test alone would keep the report. The limit may have
     * been the first visitor's own used-up quota, and the unread hops may
     * hold more flagged addresses, so the next visitor gets their own trace.
     */
    it('does not reuse a report whose flow trace a read limit cut short', async () => {
        tags.getActiveTags.mockResolvedValue({ TFlagged: ['usdt:frozen'] });
        chain.flow.mockResolvedValueOnce({
            status: 'ok',
            data: { nodes: [{ address: 'TFlagged', hops: 2, asset: 'trx' }], windowHours: 72, complete: false }
        });

        const partial = await service.check({ address: TARGET, direction: 'send', userId: 'user-1' });
        const next = await service.check({ address: TARGET, direction: 'send', userId: 'user-2' });

        expect(partial.signals.find(signal => signal.id === 'flow-exposure')?.level).toBe('check');
        expect(chain.flow).toHaveBeenCalledTimes(2);
        expect(next.signals.find(signal => signal.id === 'flow-exposure')?.level).toBe('clear');
    });

    /**
     * The trace always follows only the largest flows, so a finished trace is
     * as complete as a second one would be. Refusing to keep it as well would
     * stop almost every signed-in report with a hit being reused.
     */
    it('reuses a report whose flow trace finished with a hit', async () => {
        tags.getActiveTags.mockResolvedValue({ TFlagged: ['usdt:frozen'] });
        chain.flow.mockResolvedValue({
            status: 'ok',
            data: { nodes: [{ address: 'TFlagged', hops: 2, asset: 'trx' }], windowHours: 72, complete: true }
        });

        await service.check({ address: TARGET, direction: 'send', userId: 'user-1' });
        await service.check({ address: TARGET, direction: 'send', userId: 'user-2' });

        expect(chain.flow).toHaveBeenCalledTimes(1);
    });

    /**
     * A signal an operator setting withholds would be withheld again by a
     * second check, so it must not stop the report being reused. Otherwise a
     * deployment with TronScan off would never reuse a signed-in report.
     */
    it('reuses a report whose only missing signal was switched off by a setting', async () => {
        await service.updateSettings({ tronScanEnabled: false });

        await service.check({ address: TARGET, direction: 'send', userId: 'user-1' });
        await service.check({ address: TARGET, direction: 'send', userId: 'user-1' });

        expect(chain.contacts).toHaveBeenCalledTimes(1);
    });

    /** A report graded under the old settings must not outlive them. */
    it('drops the stored reports when the settings are saved', async () => {
        const before = await service.check({ address: TARGET, direction: 'send', userId: 'user-1' });
        await service.updateSettings({ tronScanEnabled: false });
        const after = await service.check({ address: TARGET, direction: 'send', userId: 'user-1' });

        expect(before.signals.find(signal => signal.id === 'tronscan')?.level).toBe('clear');
        expect(after.signals.find(signal => signal.id === 'tronscan')?.notCheckedReason).toBe('disabled');
    });

    /**
     * Guards the race where a check that read the old settings finishes after
     * a save has dropped the stored reports. Storing its report then would
     * serve the old TronScan result for five more minutes.
     */
    it('does not store a report from a check that was running when the settings were saved', async () => {
        let releaseContacts!: () => void;
        const held = new Promise<void>(
            /** Keep the resolver, so the test decides when the held read finishes. */
            (resolve) => { releaseContacts = resolve; }
        );
        chain.contacts.mockImplementationOnce(
            /** Hold the first check's contacts read open until the settings have been saved. */
            async () => {
                await held;
                return { status: 'ok', data: { contacts: [], total: 0, windowDays: 21 } };
            }
        );

        const inFlight = service.check({ address: TARGET, direction: 'send', userId: 'user-1' });
        await service.updateSettings({ tronScanEnabled: false });
        releaseContacts();
        await inFlight;
        const after = await service.check({ address: TARGET, direction: 'send', userId: 'user-1' });

        expect(after.signals.find(signal => signal.id === 'tronscan')?.notCheckedReason).toBe('disabled');
        expect(chain.contacts).toHaveBeenCalledTimes(2);
    });

    /**
     * The account record is reused on its own, so a report can be built from
     * a record that is already minutes old. Keeping that report for five
     * minutes more would let its account signals reach ten minutes old.
     */
    it('keeps a report built from a reused account record only until that record is five minutes old', async () => {
        await service.check({ address: TARGET, direction: 'send', userId: null });
        clock += COUNTERPARTY_REPORT_TTL_MS - 60_000;
        await service.check({ address: TARGET, direction: 'receive', userId: null });
        clock += 60_000;
        await service.check({ address: TARGET, direction: 'receive', userId: null });

        expect(accounts.getAccountFacts).toHaveBeenCalledTimes(2);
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
