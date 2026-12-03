/// <reference types="vitest" />

/**
 * @fileoverview Unit tests for the counterparty check's grading rules.
 *
 * Each rule decides what a visitor sees before sending or receiving money,
 * so the tests pin down two things for every signal: when it stops, checks,
 * or clears, and that a failed read always becomes `not-checked` and never
 * `clear`.
 */

import { describe, it, expect } from 'vitest';
import type { CounterpartyChainRead, ICounterpartyContactsRead, ICounterpartyFlowRead } from '@/types';
import { CounterpartySignalGrader, NEW_ACCOUNT_DAYS } from '../services/CounterpartySignalGrader.js';
import type { ICounterpartyAccountFacts } from '../services/ICounterpartyAccountFacts.js';

const grader = new CounterpartySignalGrader();
const TARGET = 'TTargetAddress';
const FLAGGED = 'TFlaggedAddress';
const NOW = Date.UTC(2026, 11, 1);
const DAY_MS = 86_400_000;

/**
 * Build an activated, ordinary account created a given number of days ago.
 *
 * @param ageDays - How old the account is at `NOW`.
 * @returns Account facts with the account's own key as its owner.
 */
function accountAged(ageDays: number): ICounterpartyAccountFacts {
    return { exists: true, contract: false, createdAtMs: NOW - ageDays * DAY_MS, owner: null };
}

/**
 * Wrap a contacts list as a successful read.
 *
 * @param contacts - The contacts the read returns.
 * @returns The read in the shape the chain reader produces.
 */
function contactsRead(contacts: ICounterpartyContactsRead['contacts']): CounterpartyChainRead<ICounterpartyContactsRead> {
    return { status: 'ok', data: { contacts, total: contacts.length, windowDays: 21 } };
}

/**
 * Wrap a flow trace as a successful read.
 *
 * @param addresses - The addresses reached.
 * @param complete - Whether the trace read every hop.
 * @returns The read in the shape the chain reader produces.
 */
function flowRead(addresses: string[], complete: boolean): CounterpartyChainRead<ICounterpartyFlowRead> {
    return { status: 'ok', data: { nodes: addresses.map(address => ({ address, hops: 1, asset: 'usdt' })), windowHours: 72, complete } };
}

describe('CounterpartySignalGrader', () => {
    describe('riskTags', () => {
        it('stops on a warning tag', () => {
            expect(grader.riskTags(['ofac:sdn']).level).toBe('stop');
        });

        it('clears on tags that are not warnings', () => {
            expect(grader.riskTags(['exchange:binance']).level).toBe('clear');
        });

        it('is not checked when the tag service could not be read', () => {
            expect(grader.riskTags(null)).toEqual({ id: 'risk-tags', level: 'not-checked', notCheckedReason: 'unavailable' });
        });
    });

    describe('account', () => {
        it('asks for a check before sending to an address nobody has activated', () => {
            expect(grader.account({ exists: false, contract: false, owner: null }, 'send', NOW).level).toBe('check');
        });

        it('asks for a check before sending to a contract, but clears receiving from one', () => {
            const contract: ICounterpartyAccountFacts = { exists: true, contract: true, createdAtMs: NOW - 400 * DAY_MS, owner: null };

            expect(grader.account(contract, 'send', NOW).level).toBe('check');
            expect(grader.account(contract, 'receive', NOW).level).toBe('clear');
        });

        it('asks for a check on an account younger than the new-account threshold', () => {
            const signal = grader.account(accountAged(NEW_ACCOUNT_DAYS - 1), 'receive', NOW);

            expect(signal.level).toBe('check');
            expect(signal.detail).toEqual(expect.objectContaining({ state: 'account', ageDays: NEW_ACCOUNT_DAYS - 1 }));
        });

        it('clears an older account', () => {
            expect(grader.account(accountAged(NEW_ACCOUNT_DAYS), 'send', NOW).level).toBe('clear');
        });

        it('is not checked when the lookup failed', () => {
            expect(grader.account(null, 'send', NOW).notCheckedReason).toBe('unavailable');
        });
    });

    describe('control', () => {
        /** An account that never changed its permissions comes back with no owner recorded. */
        it('treats a missing owner permission as the account controlling itself', () => {
            const signal = grader.control(TARGET, accountAged(100));

            expect(signal.level).toBe('clear');
            expect(signal.detail).toEqual(expect.objectContaining({ ownerControl: 'self-controlled' }));
        });

        it('asks for a check when the owner permission no longer holds the account\'s own key', () => {
            const facts = { ...accountAged(100), owner: { threshold: '1', keys: [{ address: 'TSomeoneElse', weight: '1' }] } };

            expect(grader.control(TARGET, facts).level).toBe('check');
        });

        it('clears shared control, which is ordinary for a multi-signature wallet', () => {
            const facts = { ...accountAged(100), owner: { threshold: '2', keys: [{ address: TARGET, weight: '1' }, { address: 'TCoSigner', weight: '1' }] } };

            expect(grader.control(TARGET, facts).detail).toEqual(expect.objectContaining({ ownerControl: 'shared-owner-control' }));
            expect(grader.control(TARGET, facts).level).toBe('clear');
        });

        it('does not apply to an address that is not activated or is a contract', () => {
            expect(grader.control(TARGET, { exists: false, contract: false, owner: null }).notCheckedReason).toBe('not-applicable');
            expect(grader.control(TARGET, { exists: true, contract: true, owner: null }).notCheckedReason).toBe('not-applicable');
        });

        it('is not checked when the weights cannot be read', () => {
            const facts = { ...accountAged(100), owner: { threshold: 'x', keys: [{ address: TARGET, weight: '1' }] } };

            expect(grader.control(TARGET, facts).notCheckedReason).toBe('failed');
        });
    });

    describe('tronScan', () => {
        const security = { blacklisted: false, fraudTransactions: false, fraudTokenCreator: false, spamMemos: false };

        it('stops on blacklisting or recorded fraud', () => {
            expect(grader.tronScan({ status: 'ok', security: { ...security, blacklisted: true } }).level).toBe('stop');
            expect(grader.tronScan({ status: 'ok', security: { ...security, fraudTransactions: true } }).level).toBe('stop');
            expect(grader.tronScan({ status: 'ok', security: { ...security, fraudTokenCreator: true } }).level).toBe('stop');
        });

        it('asks for a check on memo spam alone', () => {
            expect(grader.tronScan({ status: 'ok', security: { ...security, spamMemos: true } }).level).toBe('check');
        });

        it('clears when no flag is set', () => {
            expect(grader.tronScan({ status: 'ok', security }).level).toBe('clear');
        });

        it('names the setting that stopped the lookup', () => {
            expect(grader.tronScan({ status: 'not-configured' }).notCheckedReason).toBe('not-configured');
            expect(grader.tronScan({ status: 'disabled' }).notCheckedReason).toBe('disabled');
            expect(grader.tronScan({ status: 'switched-off' }).notCheckedReason).toBe('disabled');
            expect(grader.tronScan({ status: 'failed' }).notCheckedReason).toBe('unavailable');
        });
    });

    describe('directExposure', () => {
        const tags = { [FLAGGED]: ['ofac:sdn'] };

        it('stops when the address received value from a flagged address', () => {
            const read = contactsRead([{ address: FLAGGED, sent: 0, received: 3, valueSent: 0, valueReceived: 3 }]);

            expect(grader.directExposure(read, tags).level).toBe('stop');
        });

        it('asks for a check when the address only sent value to a flagged address', () => {
            const read = contactsRead([{ address: FLAGGED, sent: 2, received: 0, valueSent: 2, valueReceived: 0 }]);

            expect(grader.directExposure(read, tags).level).toBe('check');
        });

        /** A value payment out plus a dust reply once graded `stop`, claiming money was received. */
        it('asks for a check, not a stop, when value went out and only dust came back', () => {
            const read = contactsRead([{ address: FLAGGED, sent: 2, received: 1, valueSent: 2, valueReceived: 0 }]);

            expect(grader.directExposure(read, tags).level).toBe('check');
        });

        /** Flagged addresses send worthless transfers to thousands of strangers, who did nothing. */
        it('lists but does not escalate contact that never carried value', () => {
            const read = contactsRead([{ address: FLAGGED, sent: 0, received: 5, valueSent: 0, valueReceived: 0 }]);
            const signal = grader.directExposure(read, tags);

            expect(signal.level).toBe('clear');
            expect(signal.detail).toEqual(expect.objectContaining({ flagged: [expect.objectContaining({ address: FLAGGED })] }));
        });

        it('passes the read failure through as the reason', () => {
            expect(grader.directExposure({ status: 'error', reason: 'quota' }, tags).notCheckedReason).toBe('quota');
        });

        it('is not checked when the tags could not be read, rather than clear', () => {
            const read = contactsRead([{ address: FLAGGED, sent: 0, received: 3, valueSent: 0, valueReceived: 3 }]);

            expect(grader.directExposure(read, null).notCheckedReason).toBe('unavailable');
        });
    });

    describe('flowExposure', () => {
        const tags = { [FLAGGED]: ['usdt:frozen'] };

        it('asks for a check when a flagged address is reached', () => {
            expect(grader.flowExposure(flowRead([FLAGGED], true), tags, 'forward').level).toBe('check');
        });

        it('still reports a hit from a trace a limit cut short', () => {
            expect(grader.flowExposure(flowRead([FLAGGED], false), tags, 'forward').level).toBe('check');
        });

        it('is not checked when a cut-short trace found nothing, since the unread hops may hold a hit', () => {
            expect(grader.flowExposure(flowRead(['TClean'], false), tags, 'backward').notCheckedReason).toBe('too-large');
        });

        it('clears a complete trace with no hits', () => {
            expect(grader.flowExposure(flowRead(['TClean'], true), tags, 'backward').level).toBe('clear');
        });
    });

    describe('impersonation', () => {
        it('stops when the address imitates a contact\'s real counterparty and never moved value with that contact', () => {
            const contacts = contactsRead([{ address: 'TVictim', sent: 0, received: 1, valueSent: 0, valueReceived: 0 }]);
            const signal = grader.impersonation(contacts, { status: 'ok', data: [{ contact: 'TVictim', lookalikes: ['TReal'], valueLookalikes: ['TReal'] }] });

            expect(signal.level).toBe('stop');
            expect(signal.detail).toEqual(expect.objectContaining({ matches: [expect.objectContaining({ role: 'imitator' })] }));
        });

        /**
         * Spam on both sides once graded `stop`, which named a genuine wallet
         * the imitator whenever its real business was in a token other than
         * TRX or USDT.
         */
        it('asks for a check, not a stop, when neither side moved value with the contact', () => {
            const contacts = contactsRead([{ address: 'TVictim', sent: 0, received: 1, valueSent: 0, valueReceived: 0 }]);
            const signal = grader.impersonation(contacts, { status: 'ok', data: [{ contact: 'TVictim', lookalikes: ['TOther'], valueLookalikes: [] }] });

            expect(signal.level).toBe('check');
            expect(signal.detail).toEqual(expect.objectContaining({ matches: [expect.objectContaining({ role: 'unproven' })] }));
        });

        it('clears when the address is the one being imitated', () => {
            const contacts = contactsRead([{ address: 'TPartner', sent: 4, received: 2, valueSent: 4, valueReceived: 2 }]);
            const signal = grader.impersonation(contacts, { status: 'ok', data: [{ contact: 'TPartner', lookalikes: ['TFake'], valueLookalikes: [] }] });

            expect(signal.level).toBe('clear');
            expect(signal.detail).toEqual(expect.objectContaining({ matches: [expect.objectContaining({ role: 'imitated' })] }));
        });

        it('is not checked when the contacts or the lookalike search failed', () => {
            expect(grader.impersonation({ status: 'error', reason: 'busy' }, null).notCheckedReason).toBe('busy');
            expect(grader.impersonation(contactsRead([]), null).notCheckedReason).toBe('failed');
            expect(grader.impersonation(contactsRead([]), { status: 'error', reason: 'too-large' }).notCheckedReason).toBe('too-large');
        });
    });

    describe('permissionChanges', () => {
        const detail = { lastChangeAt: null, lastOwnerControl: null, windowDays: 21 };

        it('asks for a check on any recent change', () => {
            expect(grader.permissionChanges({ status: 'ok', data: { ...detail, updates: 1 } }).level).toBe('check');
        });

        it('clears when nothing changed', () => {
            expect(grader.permissionChanges({ status: 'ok', data: { ...detail, updates: 0 } }).level).toBe('clear');
        });
    });

    describe('verdict', () => {
        it('takes the worst level among the signals that ran', () => {
            const verdict = grader.verdict([
                grader.riskTags([]),
                grader.signInRequired('control'),
                grader.account(accountAged(1), 'send', NOW)
            ]);

            expect(verdict).toBe('check');
        });

        /** A check where nothing ran must not read as clear. */
        it('is not checked when no signal ran', () => {
            expect(grader.verdict([grader.riskTags(null), grader.account(null, 'send', NOW)])).toBe('not-checked');
        });
    });
});
