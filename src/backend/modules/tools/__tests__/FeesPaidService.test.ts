/// <reference types="vitest" />

/**
 * @fileoverview Unit tests for the fees paid check's service.
 *
 * The service is the only place that decides which of the four answers a
 * wallet gets, how many days the figures cover, and which of the extra reads
 * a check can do without. These tests run it over stubbed reads, so they need
 * no ClickHouse, TronGrid, or hook registry.
 */

import { describe, it, expect, beforeEach, vi, type Mock } from 'vitest';
import type {
    IEnergyRentalQuote,
    IFeesPaidChainBurn,
    IFeesPaidChainReader,
    IFeesPaidWindow,
    ISystemLogService,
    ITronGridAccountResponse
} from '@/types';
import {
    FeesPaidService,
    FEES_PAID_CALL_LIMIT,
    FEES_PAID_EXTRA_READ_BUDGET_MS,
    FEES_PAID_REDUCED_CALL_LIMIT,
    FEES_PAID_RESULT_TTL_MS,
    FEES_PAID_WINDOW_TTL_MS,
    type IFeesPaidServiceDependencies
} from '../services/FeesPaidService.js';

const WALLET = 'TLyqzVGLV1srkB7dToTAEqgDSfPtXRJZYH';
const OTHER_WALLET = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const QUOTA_KEY = 'anon:abc';
const NOW = Date.parse('2026-12-01T12:00:00.000Z');
const DAY_MS = 86_400_000;

/** Twenty-one days of stored history ending at the test clock. */
const WINDOW: IFeesPaidWindow = {
    start: new Date(NOW - 21 * DAY_MS).toISOString(),
    end: new Date(NOW).toISOString(),
    days: 21
};

/** A wallet that sent eight calls and burned TRX on six of them. */
const BURN: IFeesPaidChainBurn = {
    transactions: 8,
    burningTransactions: 6,
    energyFeeTrx: 42,
    burnedEnergy: 420_000,
    coveredEnergy: 130_000,
    bandwidthFeeTrx: 0.69,
    callsInWindow: 8,
    oldestCallAt: new Date(NOW - 20 * DAY_MS).toISOString()
};

/** An activated account holding 100 TRX with 50 TRX staked for energy. */
const ACCOUNT: ITronGridAccountResponse = {
    address: WALLET,
    balance: 100_000_000,
    frozenV2: [{ type: 'ENERGY', amount: 50_000_000 }]
};

/** Build a quote, overriding only the fields a test is about. */
function quote(overrides: Partial<IEnergyRentalQuote> = {}): IEnergyRentalQuote {
    return {
        providerName: 'Example Energy',
        providerPath: '/resource-markets/example-energy',
        comparisonPath: '/resource-markets',
        comparedCount: 12,
        totalTrx: 21,
        energy: 420_000,
        durationMinutes: 60,
        purchases: 6,
        capturedAt: new Date(NOW - 60_000).toISOString(),
        ...overrides
    };
}

/** A logger stub whose calls the tests can inspect. */
function createLogger(): ISystemLogService {
    return { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), child: vi.fn() } as unknown as ISystemLogService;
}

describe('FeesPaidService', () => {
    let chain: { window: Mock<IFeesPaidChainReader['window']>; burn: Mock<IFeesPaidChainReader['burn']> };
    let readAccount: Mock<IFeesPaidServiceDependencies['readAccount']>;
    let readTrxUsd: Mock<IFeesPaidServiceDependencies['readTrxUsd']>;
    let readRentalQuotes: Mock<IFeesPaidServiceDependencies['readRentalQuotes']>;
    let logger: ISystemLogService;
    let clock: number;
    let service: FeesPaidService;

    beforeEach(() => {
        chain = {
            window: vi.fn<IFeesPaidChainReader['window']>().mockResolvedValue({ status: 'ok', data: WINDOW }),
            burn: vi.fn<IFeesPaidChainReader['burn']>().mockResolvedValue({ status: 'ok', data: BURN })
        };
        readAccount = vi.fn<IFeesPaidServiceDependencies['readAccount']>().mockResolvedValue(ACCOUNT);
        readTrxUsd = vi.fn<IFeesPaidServiceDependencies['readTrxUsd']>().mockResolvedValue({ priceUsd: 0.25, day: '2026-12-01' });
        readRentalQuotes = vi.fn<IFeesPaidServiceDependencies['readRentalQuotes']>().mockResolvedValue([quote()]);
        logger = createLogger();
        clock = NOW;
        service = new FeesPaidService({
            chain,
            readAccount,
            energyFromTrx: trx => trx * 10,
            readTrxUsd,
            readRentalQuotes,
            logger,
            now: () => clock
        });
    });

    /**
     * Build a service over the same stubbed reads with a deadline timer the
     * test controls, so no test waits out a real deadline.
     *
     * @param startDeadline - The timer the service starts for each extra read.
     * @returns The service.
     */
    function serviceWithDeadline(startDeadline: NonNullable<IFeesPaidServiceDependencies['startDeadline']>): FeesPaidService {
        return new FeesPaidService({
            chain,
            readAccount,
            energyFromTrx: trx => trx * 10,
            readTrxUsd,
            readRentalQuotes,
            logger,
            now: () => clock,
            startDeadline
        });
    }

    describe('check()', () => {
        it('reports a wallet that burned TRX, with its account, the cheapest rental, and a monthly projection', async () => {
            const outcome = await service.check(WALLET, QUOTA_KEY);

            expect(outcome.status).toBe('ok');
            const result = outcome.status === 'ok' ? outcome.data : null;
            expect(result).toMatchObject({
                address: WALLET,
                status: 'burned',
                window: WINDOW,
                coveredFrom: WINDOW.start,
                coveredDays: 21,
                truncated: false,
                account: { balanceTrx: 100, stakedForEnergyTrx: 50, delegatedInTrx: 0, dailyEnergy: 500 },
                trxUsd: { priceUsd: 0.25, day: '2026-12-01' },
                checkedAt: new Date(NOW).toISOString()
            });
            expect(result?.burn).toEqual({
                transactions: 8,
                burningTransactions: 6,
                energyFeeTrx: 42,
                burnedEnergy: 420_000,
                coveredEnergy: 130_000,
                bandwidthFeeTrx: 0.69
            });
            expect(result?.rental?.quote.providerName).toBe('Example Energy');
            expect(result?.rental?.savingsTrx).toBe(21);
            expect(result?.rental?.savingsPercent).toBe(50);
            expect(result?.projectedMonthlyFeeTrx).toBe(60);
        });

        it('reads the burn inside the stored span, with the full call limit, charged to the caller', async () => {
            await service.check(WALLET, QUOTA_KEY);

            expect(chain.window).toHaveBeenCalledWith(QUOTA_KEY);
            expect(chain.burn).toHaveBeenCalledTimes(1);
            expect(chain.burn).toHaveBeenCalledWith({
                address: WALLET,
                since: new Date(WINDOW.start),
                until: new Date(WINDOW.end),
                limit: FEES_PAID_CALL_LIMIT,
                quotaKey: QUOTA_KEY
            });
        });

        it('asks for a rental price for the energy burned over the days covered', async () => {
            await service.check(WALLET, QUOTA_KEY);

            expect(readRentalQuotes).toHaveBeenCalledWith({ energy: 420_000, periodDays: 21 });
        });

        it('reports covered when the wallet sent calls and burned nothing for energy, and asks for no rental price', async () => {
            chain.burn.mockResolvedValue({ status: 'ok', data: { ...BURN, burningTransactions: 0, energyFeeTrx: 0, burnedEnergy: 0 } });

            const outcome = await service.check(WALLET, QUOTA_KEY);

            expect(outcome).toMatchObject({ status: 'ok', data: { status: 'covered', rental: null, projectedMonthlyFeeTrx: null } });
            expect(readRentalQuotes).not.toHaveBeenCalled();
        });

        it('reports quiet when an activated wallet sent no contract calls', async () => {
            chain.burn.mockResolvedValue({
                status: 'ok',
                data: { ...BURN, transactions: 0, burningTransactions: 0, energyFeeTrx: 0, burnedEnergy: 0, coveredEnergy: 0, bandwidthFeeTrx: 0, callsInWindow: 0, oldestCallAt: null }
            });

            const outcome = await service.check(WALLET, QUOTA_KEY);

            expect(outcome).toMatchObject({ status: 'ok', data: { status: 'quiet', rental: null } });
            expect(outcome.status === 'ok' && outcome.data.burn).toMatchObject({ transactions: 0 });
            expect(outcome.status === 'ok' && outcome.data.account).not.toBeNull();
        });

        it('reports inactive, with no burn and no account, for an address that was never activated', async () => {
            readAccount.mockResolvedValue({});
            chain.burn.mockResolvedValue({
                status: 'ok',
                data: { ...BURN, transactions: 0, burningTransactions: 0, energyFeeTrx: 0, burnedEnergy: 0, coveredEnergy: 0, bandwidthFeeTrx: 0, callsInWindow: 0, oldestCallAt: null }
            });

            const outcome = await service.check(WALLET, QUOTA_KEY);

            expect(outcome).toMatchObject({ status: 'ok', data: { status: 'inactive', burn: null, account: null, rental: null } });
        });

        /**
         * A TronGrid outage must not tell a visitor their wallet does not
         * exist, so an unread account never produces the inactive answer.
         */
        it.each([
            { label: 'resolves null', arrange: (): void => { readAccount.mockResolvedValue(null); } },
            { label: 'rejects', arrange: (): void => { readAccount.mockRejectedValue(new Error('TronGrid is down')); } }
        ])('still answers, without account figures, when the account lookup $label', async ({ arrange }) => {
            arrange();

            const outcome = await service.check(WALLET, QUOTA_KEY);

            expect(outcome).toMatchObject({ status: 'ok', data: { status: 'burned', account: null } });
            expect(outcome.status === 'ok' && outcome.data.burn).not.toBeNull();
        });

        /**
         * An unresponsive TronGrid makes the account lookup wait out four
         * request timeouts and their backoff, which is longer than the browser
         * gives the whole check. The deadline is what keeps the burn figures
         * reaching the page during an outage at the vendor.
         */
        it('answers without account figures when the account lookup passes its deadline', async () => {
            const stop = vi.fn<() => void>();
            const startDeadline = vi.fn<NonNullable<IFeesPaidServiceDependencies['startDeadline']>>(
                /** Expire at once, as if the read had already used its whole budget. */
                (_ms, onExpired) => {
                    onExpired();
                    return stop;
                }
            );
            readAccount.mockReturnValue(new Promise<ITronGridAccountResponse | null>(
                /** Never settle, as a request to an unresponsive vendor does. */
                () => undefined
            ));

            const outcome = await serviceWithDeadline(startDeadline).check(WALLET, QUOTA_KEY);

            expect(outcome).toMatchObject({ status: 'ok', data: { status: 'burned', account: null } });
            expect(outcome.status === 'ok' && outcome.data.burn).not.toBeNull();
            expect(startDeadline).toHaveBeenCalledWith(FEES_PAID_EXTRA_READ_BUDGET_MS, expect.any(Function));
            expect(logger.warn).toHaveBeenCalled();
        });

        /**
         * A deadline left running would hold the process open, so every extra
         * read that answers in time must stop its own.
         */
        it('stops the deadline of every extra read that answers in time', async () => {
            const stop = vi.fn<() => void>();
            const startDeadline = vi.fn<NonNullable<IFeesPaidServiceDependencies['startDeadline']>>(
                /** Never expire, so each read wins and has to stop its own deadline. */
                () => stop
            );

            const outcome = await serviceWithDeadline(startDeadline).check(WALLET, QUOTA_KEY);

            expect(outcome).toMatchObject({ status: 'ok', data: { status: 'burned' } });
            expect(startDeadline).toHaveBeenCalledTimes(3);
            expect(stop).toHaveBeenCalledTimes(3);
            expect(logger.warn).not.toHaveBeenCalled();
        });

        it('logs a warning and answers without a price when the TRX close cannot be read', async () => {
            readTrxUsd.mockRejectedValue(new Error('price history is down'));

            const outcome = await service.check(WALLET, QUOTA_KEY);

            expect(outcome).toMatchObject({ status: 'ok', data: { status: 'burned', trxUsd: null } });
            expect(logger.warn).toHaveBeenCalled();
        });

        it('answers without a rental when the quote hook throws or gives nothing usable', async () => {
            readRentalQuotes.mockRejectedValueOnce(new Error('hook failed'));
            const failed = await service.check(WALLET, QUOTA_KEY);
            readRentalQuotes.mockResolvedValueOnce([quote({ energy: 1_000 }), quote({ totalTrx: 0 }), quote({ providerName: ' ' })]);
            const unusable = await service.check(OTHER_WALLET, QUOTA_KEY);

            expect(failed).toMatchObject({ status: 'ok', data: { status: 'burned', rental: null } });
            expect(unusable).toMatchObject({ status: 'ok', data: { status: 'burned', rental: null } });
        });

        /**
         * Quotes come from plugins. A link that leaves the site, or a field
         * the contract does not name, must not reach a public response.
         */
        it('keeps the cheapest quote, drops links that leave the site, and copies no extra field', async () => {
            const cheapest = { ...quote({ totalTrx: 10, providerPath: '//evil.example/buy', comparisonPath: 'https://evil.example' }), referralUrl: 'https://evil.example' };
            readRentalQuotes.mockResolvedValue([quote({ totalTrx: 30 }), cheapest]);

            const outcome = await service.check(WALLET, QUOTA_KEY);
            const rental = outcome.status === 'ok' ? outcome.data.rental : null;

            expect(rental?.quote.totalTrx).toBe(10);
            expect(rental?.quote.providerPath).toBeNull();
            expect(rental?.quote.comparisonPath).toBeNull();
            expect(rental?.quote).not.toHaveProperty('referralUrl');
        });

        /**
         * A URL parser strips an embedded tab or newline before it reads the
         * leading slashes, so a link that looks like a path on this site can
         * still resolve to another one.
         */
        it('drops a link whose embedded tab or newline would resolve to another site', async () => {
            readRentalQuotes.mockResolvedValue([quote({ totalTrx: 10, providerPath: '/\t/evil.example', comparisonPath: '/\n/evil.example' })]);

            const outcome = await service.check(WALLET, QUOTA_KEY);
            const rental = outcome.status === 'ok' ? outcome.data.rental : null;

            expect(rental?.quote.totalTrx).toBe(10);
            expect(rental?.quote.providerPath).toBeNull();
            expect(rental?.quote.comparisonPath).toBeNull();
        });

        it('reports a rental that would have cost more as a negative saving', async () => {
            readRentalQuotes.mockResolvedValue([quote({ totalTrx: 63 })]);

            const outcome = await service.check(WALLET, QUOTA_KEY);
            const rental = outcome.status === 'ok' ? outcome.data.rental : null;

            expect(rental?.savingsTrx).toBe(-21);
            expect(rental?.savingsPercent).toBe(-50);
        });

        /**
         * A wallet with more calls than the limit is summed from its newest
         * calls only, so the figures cover from the oldest call summed, and
         * the projection must divide by that shorter span.
         */
        it('marks a sampled answer and covers only the days back to the oldest call summed', async () => {
            chain.burn.mockResolvedValue({
                status: 'ok',
                data: { ...BURN, callsInWindow: FEES_PAID_CALL_LIMIT + 1, oldestCallAt: new Date(NOW - 3 * DAY_MS).toISOString() }
            });

            const outcome = await service.check(WALLET, QUOTA_KEY);

            expect(outcome).toMatchObject({
                status: 'ok',
                data: { truncated: true, coveredFrom: new Date(NOW - 3 * DAY_MS).toISOString(), coveredDays: 3, projectedMonthlyFeeTrx: 420 }
            });
            expect(readRentalQuotes).toHaveBeenCalledWith({ energy: 420_000, periodDays: 3 });
        });

        /**
         * The day count is rounded for the page's wording, so the projection
         * divides by the time the sample really covers. Dividing 42 TRX by
         * the rounded two days would give 630 a month and not 840.
         */
        it('projects the month from the time the sample covers, not from the rounded day count', async () => {
            chain.burn.mockResolvedValue({
                status: 'ok',
                data: { ...BURN, callsInWindow: FEES_PAID_CALL_LIMIT + 1, oldestCallAt: new Date(NOW - 1.5 * DAY_MS).toISOString() }
            });

            const outcome = await service.check(WALLET, QUOTA_KEY);

            expect(outcome).toMatchObject({ status: 'ok', data: { status: 'burned', coveredDays: 2, projectedMonthlyFeeTrx: 840 } });
        });

        /**
         * A busy wallet's newest calls can span two hours. Treating that as a
         * full day would understate the month twelve times over, and two hours
         * say too little about a month to project from at all.
         */
        it('gives no projection when the calls summed cover less than a day', async () => {
            chain.burn.mockResolvedValue({
                status: 'ok',
                data: { ...BURN, callsInWindow: FEES_PAID_CALL_LIMIT + 1, oldestCallAt: new Date(NOW - DAY_MS / 12).toISOString() }
            });

            const outcome = await service.check(WALLET, QUOTA_KEY);

            expect(outcome).toMatchObject({ status: 'ok', data: { status: 'burned', truncated: true, coveredDays: 1, projectedMonthlyFeeTrx: null } });
        });

        it('retries once with the reduced call limit when the full read is too large, and marks the answer sampled against that limit', async () => {
            chain.burn
                .mockResolvedValueOnce({ status: 'error', reason: 'too-large' })
                .mockResolvedValueOnce({
                    status: 'ok',
                    data: { ...BURN, callsInWindow: FEES_PAID_REDUCED_CALL_LIMIT + 1, oldestCallAt: new Date(NOW - DAY_MS).toISOString() }
                });

            const outcome = await service.check(WALLET, QUOTA_KEY);

            expect(chain.burn).toHaveBeenCalledTimes(2);
            expect(chain.burn.mock.calls[1][0]).toMatchObject({ limit: FEES_PAID_REDUCED_CALL_LIMIT });
            expect(outcome).toMatchObject({ status: 'ok', data: { truncated: true, coveredDays: 1 } });
        });

        /**
         * A second read cannot fix a used-up quota or a full account. It would
         * only spend more of what is already short. The account lookup shares
         * its TronGrid queue with block sync, so a refused check must not
         * start it either.
         */
        it.each(['quota', 'busy', 'unavailable', 'failed'] as const)('does not retry, starts no extra read, and returns the reason when the burn read fails as %s', async (reason) => {
            chain.burn.mockResolvedValue({ status: 'error', reason });

            const outcome = await service.check(WALLET, QUOTA_KEY);

            expect(outcome).toEqual({ status: 'error', reason });
            expect(chain.burn).toHaveBeenCalledTimes(1);
            expect(readAccount).not.toHaveBeenCalled();
            expect(readTrxUsd).not.toHaveBeenCalled();
        });

        it('returns the reason and reads no burn when the span cannot be read', async () => {
            chain.window.mockResolvedValue({ status: 'error', reason: 'quota' });

            const outcome = await service.check(WALLET, QUOTA_KEY);

            expect(outcome).toEqual({ status: 'error', reason: 'quota' });
            expect(chain.burn).not.toHaveBeenCalled();
        });

        it('answers unavailable when no receipts are stored at all', async () => {
            chain.window.mockResolvedValue({ status: 'ok', data: null });

            const outcome = await service.check(WALLET, QUOTA_KEY);

            expect(outcome).toEqual({ status: 'error', reason: 'unavailable' });
            expect(chain.burn).not.toHaveBeenCalled();
        });

        it('reuses a wallet\'s answer for five minutes and reads again after that', async () => {
            await service.check(WALLET, QUOTA_KEY);
            clock += FEES_PAID_RESULT_TTL_MS - 1;
            await service.check(WALLET, 'another-caller');
            expect(chain.burn).toHaveBeenCalledTimes(1);

            clock += 1;
            await service.check(WALLET, QUOTA_KEY);
            expect(chain.burn).toHaveBeenCalledTimes(2);
        });

        /**
         * A cached failure would serve one caller's used-up quota to every
         * other caller who checks the same wallet.
         */
        it('does not cache a failed check', async () => {
            chain.burn.mockResolvedValueOnce({ status: 'error', reason: 'quota' });

            const first = await service.check(WALLET, QUOTA_KEY);
            const second = await service.check(WALLET, 'another-caller');

            expect(first.status).toBe('error');
            expect(second.status).toBe('ok');
        });
    });

    describe('window()', () => {
        it('reuses a span that was read for ten minutes, whoever asks', async () => {
            await service.window('first');
            clock += FEES_PAID_WINDOW_TTL_MS - 1;
            const reused = await service.window('second');
            expect(chain.window).toHaveBeenCalledTimes(1);
            expect(reused).toEqual({ status: 'ok', data: WINDOW });

            clock += 1;
            await service.window('third');
            expect(chain.window).toHaveBeenCalledTimes(2);
            expect(chain.window).toHaveBeenLastCalledWith('third');
        });

        it('caches neither a failed read nor an empty history', async () => {
            chain.window
                .mockResolvedValueOnce({ status: 'error', reason: 'busy' })
                .mockResolvedValueOnce({ status: 'ok', data: null });

            const failed = await service.window(QUOTA_KEY);
            const empty = await service.window(QUOTA_KEY);
            const read = await service.window(QUOTA_KEY);

            expect(failed).toEqual({ status: 'error', reason: 'busy' });
            expect(empty).toEqual({ status: 'ok', data: null });
            expect(read).toEqual({ status: 'ok', data: WINDOW });
            expect(chain.window).toHaveBeenCalledTimes(3);
        });
    });
});
