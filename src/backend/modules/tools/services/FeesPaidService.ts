/**
 * @fileoverview The fees paid check: what one wallet burned in fees for its contract calls.
 *
 * A check reads the wallet's contract calls and their receipts from the
 * stored chain data, the wallet's balance and stake from TronGrid, and the
 * latest TRX close. When the wallet burned TRX for energy it also asks, through
 * the `http.energyRentalQuotes` hook, what renting that energy would have
 * cost. Only the chain read can fail a check. The other three are extras, and
 * a check answers without whichever of them could not be read.
 *
 * Every dependency is passed in, so the service knows nothing about
 * ClickHouse, TronGrid, the hook registry, or which component gives quotes.
 */

import type {
    FeesPaidChainRead,
    FeesPaidStatus,
    IEnergyRentalQuote,
    IEnergyRentalQuoteContext,
    IFeesPaidBurn,
    IFeesPaidChainBurn,
    IFeesPaidChainReader,
    IFeesPaidRental,
    IFeesPaidResult,
    IFeesPaidTrxPrice,
    IFeesPaidWindow,
    ISystemLogService,
    ITronGridAccountResponse
} from '@/types';
import { accountExists, buildFeesPaidAccount } from './buildFeesPaidAccount.js';
import { pickCheapestRentalQuote } from './pickCheapestRentalQuote.js';

/**
 * How long the span of stored history is reused. The span moves forward one
 * block every three seconds, and its two ends only decide how many days the
 * answer covers, so ten minutes of staleness changes nothing a visitor sees.
 */
export const FEES_PAID_WINDOW_TTL_MS = 10 * 60_000;

/**
 * How long one wallet's answer is reused. A visitor reloading the page, or a
 * shared link opened by several people, then costs no ClickHouse read.
 */
export const FEES_PAID_RESULT_TTL_MS = 5 * 60_000;

/** The most answers kept. The oldest is dropped first, so memory stays bounded. */
export const FEES_PAID_RESULT_CACHE_SIZE = 500;

/**
 * The most contract calls summed for one wallet, newest first. Each call adds
 * a receipt lookup, and a wallet with more than this is an exchange or a bot
 * whose total a 5,000-call sample already describes.
 */
export const FEES_PAID_CALL_LIMIT = 5_000;

/**
 * The limit a check falls back to when ClickHouse refuses the full read as
 * too large. Receipts are stored by block, so the calls of a very busy wallet
 * are spread over enough blocks to pass the account's row limit. A tenth of
 * the calls reads a tenth of the blocks.
 */
export const FEES_PAID_REDUCED_CALL_LIMIT = 500;

/**
 * How long one extra read may take before the check answers without it.
 *
 * The browser abandons a check after 30 seconds, and an unresponsive TronGrid
 * makes the account lookup wait out four 10-second request timeouts and their
 * backoff, about 45 seconds, before it resolves null. Without a deadline here
 * an outage at the vendor throws away a chain read that already succeeded.
 * The extras run in two rounds, the account and the TRX close together and
 * then the rental quotes, so this budget is spent at most twice and leaves
 * the chain read the rest of the browser's 30 seconds.
 */
export const FEES_PAID_EXTRA_READ_BUDGET_MS = 5_000;

/** The length of the month the burn is projected to. */
const PROJECTION_DAYS = 30;

/** One day in milliseconds. */
const DAY_MS = 86_400_000;

/** What the service is built from. */
export interface IFeesPaidServiceDependencies {
    /** The chain reads, bound to the check's own ClickHouse account. */
    chain: IFeesPaidChainReader;
    /**
     * Reads the wallet's account record from the network. Resolves with an
     * empty object for an address that was never activated and null when the
     * lookup failed.
     */
    readAccount: (address: string) => Promise<ITronGridAccountResponse | null>;
    /** Converts staked TRX to energy a day at the network's current ratio. */
    energyFromTrx: (trx: number) => number;
    /** Reads the latest TRX close, or null when none is recent enough. */
    readTrxUsd: () => Promise<IFeesPaidTrxPrice | null>;
    /** Asks every component that tracks rental providers what the burned energy would have cost to rent. */
    readRentalQuotes: (context: IEnergyRentalQuoteContext) => Promise<ReadonlyArray<IEnergyRentalQuote>>;
    /** Where a failed extra read is recorded. */
    logger: ISystemLogService;
    /** The clock, in milliseconds. Defaults to `Date.now`; a test passes its own. */
    now?: () => number;
    /**
     * Starts the deadline one extra read runs under and returns the function
     * that stops it. Defaults to a real timer; a test passes its own, so no
     * test waits out a deadline.
     */
    startDeadline?: (ms: number, onExpired: () => void) => () => void;
}

/** One cached answer and when it stops being reused. */
interface ICachedResult {
    result: IFeesPaidResult;
    expiresAt: number;
}

/** The burn read and the call limit it ran with, which decides whether the answer is a sample. */
interface IBurnRead {
    read: FeesPaidChainRead<IFeesPaidChainBurn>;
    limit: number;
}

/**
 * Start a real timer for an extra read's deadline.
 *
 * The service stops the timer whichever way the read ends, so a deadline
 * never outlives the check that set it.
 *
 * @param ms - How long the read may take.
 * @param onExpired - Called when the read has taken longer than that.
 * @returns The function that stops the timer.
 */
function startRealDeadline(ms: number, onExpired: () => void): () => void {
    const timer = setTimeout(onExpired, ms);
    return () => clearTimeout(timer);
}

/**
 * Runs fees paid checks and serves the span of history they cover.
 */
export class FeesPaidService {
    /** The cached span and when it expires. Only a span that was read is kept. */
    private cachedWindow: { window: IFeesPaidWindow; expiresAt: number } | null = null;

    /** Answers by wallet, in the order they were stored, so the first key is the oldest. */
    private readonly results = new Map<string, ICachedResult>();

    /** The clock every time comparison uses. */
    private readonly now: () => number;

    /** How every extra read's deadline is started. */
    private readonly startDeadline: (ms: number, onExpired: () => void) => () => void;

    /**
     * @param deps - The chain reader, the three extra reads, the logger, the clock, and the deadline timer.
     */
    constructor(private readonly deps: IFeesPaidServiceDependencies) {
        this.now = deps.now ?? Date.now;
        this.startDeadline = deps.startDeadline ?? startRealDeadline;
    }

    /**
     * Read the span of stored chain history a check covers.
     *
     * A span that was read is reused for ten minutes, whoever asks. A failed
     * read and an empty history are never cached, so the next caller tries
     * again as soon as chain data is back.
     *
     * @param quotaKey - The id the read is charged to when the cache is cold.
     * @returns The span, null when no receipts are stored, or why the read failed.
     */
    async window(quotaKey: string): Promise<FeesPaidChainRead<IFeesPaidWindow | null>> {
        let read: FeesPaidChainRead<IFeesPaidWindow | null>;
        if (this.cachedWindow && this.cachedWindow.expiresAt > this.now()) {
            read = { status: 'ok', data: this.cachedWindow.window };
        } else {
            read = await this.deps.chain.window(quotaKey);
            this.cachedWindow = read.status === 'ok' && read.data
                ? { window: read.data, expiresAt: this.now() + FEES_PAID_WINDOW_TTL_MS }
                : null;
        }
        return read;
    }

    /**
     * Check one wallet.
     *
     * An answer is reused for five minutes. Only a finished answer is cached,
     * so one caller's used-up quota is never served to another caller.
     *
     * @param address - The wallet, base58, already validated.
     * @param quotaKey - The id the chain reads are charged to.
     * @returns The answer, or why the chain could not be read. `unavailable`
     *          when no receipts are stored at all.
     */
    async check(address: string, quotaKey: string): Promise<FeesPaidChainRead<IFeesPaidResult>> {
        let outcome: FeesPaidChainRead<IFeesPaidResult>;
        const cached = this.results.get(address);
        if (cached && cached.expiresAt > this.now()) {
            outcome = { status: 'ok', data: cached.result };
        } else {
            outcome = await this.compute(address, quotaKey);
            if (outcome.status === 'ok') {
                this.remember(address, outcome.data);
            }
        }
        return outcome;
    }

    /**
     * Run every read of one check and assemble the answer.
     *
     * The burn read runs first and alone. It is the only read that can fail a
     * check, and the account lookup behind it spends a slot on the TronGrid
     * queue live block sync shares, so a check whose burn read is refused as
     * busy or over quota must not start that lookup or wait out its retries
     * before returning the refusal. The two extras still run together, so a
     * successful check takes one round trip longer than the burn read and not
     * two.
     *
     * @param address - The wallet, base58.
     * @param quotaKey - The id the chain reads are charged to.
     * @returns The answer, or why the chain could not be read.
     */
    private async compute(address: string, quotaKey: string): Promise<FeesPaidChainRead<IFeesPaidResult>> {
        let outcome: FeesPaidChainRead<IFeesPaidResult>;
        const windowRead = await this.window(quotaKey);
        if (windowRead.status === 'error') {
            outcome = windowRead;
        } else if (windowRead.data === null) {
            outcome = { status: 'error', reason: 'unavailable' };
        } else {
            const window = windowRead.data;
            const burnRead = await this.readBurn(address, window, quotaKey);
            if (burnRead.read.status === 'error') {
                outcome = burnRead.read;
            } else {
                const [account, trxUsd] = await Promise.all([
                    this.optional('account', () => this.deps.readAccount(address)),
                    this.optional('TRX close', () => this.deps.readTrxUsd())
                ]);
                outcome = { status: 'ok', data: await this.assemble(address, window, burnRead.read.data, burnRead.limit, account, trxUsd) };
            }
        }
        return outcome;
    }

    /**
     * Read the wallet's burn, falling back to fewer calls when the full read is too large.
     *
     * Only `too-large` is retried. A used-up quota or a full account is not
     * fixed by asking for less, and a second read would only spend more of it.
     *
     * @param address - The wallet, base58.
     * @param window - The span to read inside.
     * @param quotaKey - The id the reads are charged to.
     * @returns The read and the call limit it ran with.
     */
    private async readBurn(address: string, window: IFeesPaidWindow, quotaKey: string): Promise<IBurnRead> {
        const query = { address, since: new Date(window.start), until: new Date(window.end), quotaKey };
        let limit = FEES_PAID_CALL_LIMIT;
        let read = await this.deps.chain.burn({ ...query, limit });
        if (read.status === 'error' && read.reason === 'too-large') {
            limit = FEES_PAID_REDUCED_CALL_LIMIT;
            read = await this.deps.chain.burn({ ...query, limit });
        }
        return { read, limit };
    }

    /**
     * Turn the reads into the answer.
     *
     * The wallet counts as existing when its account record says so, when it
     * signed a call in the span, or when the account could not be read at all:
     * a failed lookup must not tell a visitor their wallet does not exist.
     *
     * @param address - The wallet, base58.
     * @param window - The span the burn was read inside.
     * @param burn - The burn figures.
     * @param limit - The call limit the burn read ran with.
     * @param account - The account record, null or undefined when it could not be read.
     * @param trxUsd - The TRX close, null or undefined when none could be read.
     * @returns The answer.
     */
    private async assemble(
        address: string,
        window: IFeesPaidWindow,
        burn: IFeesPaidChainBurn,
        limit: number,
        account: ITronGridAccountResponse | null | undefined,
        trxUsd: IFeesPaidTrxPrice | null | undefined
    ): Promise<IFeesPaidResult> {
        const accountRead = account !== undefined && account !== null;
        const activated = accountRead && accountExists(account);
        const exists = !accountRead || activated || burn.transactions > 0;
        const truncated = burn.callsInWindow > limit && burn.oldestCallAt !== null;
        const coveredFrom = truncated && burn.oldestCallAt ? burn.oldestCallAt : window.start;
        const coveredMs = Date.parse(window.end) - Date.parse(coveredFrom);
        const coveredDays = Math.max(1, Math.round(coveredMs / DAY_MS));
        const status = this.statusOf(exists, burn);
        const publicBurn: IFeesPaidBurn = {
            transactions: burn.transactions,
            burningTransactions: burn.burningTransactions,
            energyFeeTrx: burn.energyFeeTrx,
            burnedEnergy: burn.burnedEnergy,
            coveredEnergy: burn.coveredEnergy,
            bandwidthFeeTrx: burn.bandwidthFeeTrx
        };
        return {
            address,
            status,
            window,
            coveredFrom,
            coveredDays,
            truncated,
            burn: exists ? publicBurn : null,
            account: activated && account ? buildFeesPaidAccount(account, this.deps.energyFromTrx) : null,
            rental: status === 'burned' ? await this.rental(burn, coveredDays) : null,
            projectedMonthlyFeeTrx: status === 'burned' ? this.projectMonthly(burn.energyFeeTrx, coveredMs) : null,
            trxUsd: trxUsd ?? null,
            checkedAt: new Date(this.now()).toISOString()
        };
    }

    /**
     * Scale the energy burn to a month at the rate the sample itself shows.
     *
     * `coveredDays` is rounded and never drops below one day, so the page can
     * word it as "the last N days". Dividing the burn by that number would
     * treat a sample the call limit cut down to a few hours as though it took
     * a whole day, and report a rate many times lower than the wallet's own.
     * The projection therefore divides by the time the sample really covers.
     * A sample shorter than a day gets no projection, because a few hours of
     * activity says too little about a month.
     *
     * @param energyFeeTrx - TRX the summed calls burned for energy.
     * @param coveredMs - Milliseconds from the start of the covered span to its end.
     * @returns The 30-day figure, or null when the sample is too short to project from.
     */
    private projectMonthly(energyFeeTrx: number, coveredMs: number): number | null {
        return coveredMs >= DAY_MS
            ? (energyFeeTrx * PROJECTION_DAYS * DAY_MS) / coveredMs
            : null;
    }

    /**
     * Name which of the four answers the figures give.
     *
     * @param exists - Whether an account exists at the address.
     * @param burn - The burn figures.
     * @returns The status the page words its headline from.
     */
    private statusOf(exists: boolean, burn: IFeesPaidChainBurn): FeesPaidStatus {
        let status: FeesPaidStatus = 'covered';
        if (!exists) {
            status = 'inactive';
        } else if (burn.transactions === 0) {
            status = 'quiet';
        } else if (burn.energyFeeTrx > 0) {
            status = 'burned';
        }
        return status;
    }

    /**
     * Ask what renting the burned energy would have cost and keep the cheapest usable quote.
     *
     * The saving can be zero or negative. It is reported as it is, and the
     * page decides what to say about a rental that would not have been cheaper.
     *
     * @param burn - The burn figures.
     * @param coveredDays - The days the burn happened over.
     * @returns The quote with its saving, or null when no component gave a usable one.
     */
    private async rental(burn: IFeesPaidChainBurn, coveredDays: number): Promise<IFeesPaidRental | null> {
        let rental: IFeesPaidRental | null = null;
        const energy = Math.ceil(burn.burnedEnergy);
        if (energy >= 1) {
            const quotes = await this.optional('rental quotes', () => this.deps.readRentalQuotes({ energy, periodDays: coveredDays }));
            const quote = pickCheapestRentalQuote(quotes ?? [], energy);
            if (quote) {
                const savingsTrx = burn.energyFeeTrx - quote.totalTrx;
                rental = { quote, savingsTrx, savingsPercent: (savingsTrx / burn.energyFeeTrx) * 100 };
            }
        }
        return rental;
    }

    /**
     * Run a read the check can answer without, under its own deadline.
     *
     * A read that hangs is abandoned and not waited out, because the browser
     * gives the whole check less time than one TronGrid lookup can spend on
     * its request timeouts and retries, and an extra read must never cost a
     * visitor the chain figures the check already has. The abandoned read
     * keeps running, since nothing here can cancel it, and its late result is
     * dropped. The deadline is stopped whichever side wins, so no timer is
     * left behind.
     *
     * @param label - What was being read, for the log entry.
     * @param read - The read.
     * @returns What the read resolved with, or undefined when it threw or passed its deadline.
     */
    private async optional<T>(label: string, read: () => Promise<T>): Promise<T | undefined> {
        let value: T | undefined;
        let stopDeadline: () => void = () => undefined;
        try {
            value = await new Promise<T>(
                /** Settle with whichever comes first, the read or its deadline. A promise settles once, so the loser is ignored. */
                (resolve, reject) => {
                    stopDeadline = this.startDeadline(
                        FEES_PAID_EXTRA_READ_BUDGET_MS,
                        /** Fail the wait so the check answers without this read. */
                        () => reject(new Error(`The ${label} read passed its ${FEES_PAID_EXTRA_READ_BUDGET_MS}ms deadline`))
                    );
                    read().then(resolve, reject);
                }
            );
        } catch (error) {
            this.deps.logger.warn({ error }, `Fees paid check could not read the ${label}`);
        } finally {
            stopDeadline();
        }
        return value;
    }

    /**
     * Store an answer and drop the oldest one when the cache is over its size.
     *
     * The wallet's entry is deleted before it is set, so a refreshed answer
     * moves to the end of the map and is the last to be dropped. One answer is
     * added per call, so dropping one keeps the cache at its size.
     *
     * @param address - The wallet the answer is for.
     * @param result - The answer.
     */
    private remember(address: string, result: IFeesPaidResult): void {
        this.results.delete(address);
        this.results.set(address, { result, expiresAt: this.now() + FEES_PAID_RESULT_TTL_MS });
        if (this.results.size > FEES_PAID_RESULT_CACHE_SIZE) {
            const oldest = this.results.keys().next().value;
            if (oldest !== undefined) {
                this.results.delete(oldest);
            }
        }
    }
}
