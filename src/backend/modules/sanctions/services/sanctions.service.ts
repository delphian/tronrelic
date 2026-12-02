/**
 * @fileoverview The sanctions module's settings and the location check other
 * components depend on, published as `'sanctions'`.
 *
 * A component asks per request, so the settings are read often and change
 * only when an administrator saves `/system/sanctions`. The service keeps them
 * in memory and reloads them only after a save. The decision itself is
 * `resolveSanctionsState` in `@/types`; this service only supplies the
 * settings and reads the two headers. The same cached settings also tell the
 * module's request monitor whether and how often to log list matches.
 */

import type {
    IDatabaseService,
    IHttpRequest,
    ISanctionsPublicConfig,
    ISanctionsService,
    ISanctionsSettings,
    ISanctionsState,
    ISystemLogService
} from '@/types';
import {
    DEFAULT_SANCTIONED_COUNTRIES,
    DEFAULT_SANCTIONED_REGIONS,
    REGION_CODE_PATTERN,
    REGION_HEADER,
    SANCTIONS_LOG_LIMITS,
    normalizeCountryCode,
    resolveSanctionsState
} from '@/types';
import type { ISanctionsSettingsDocument } from '../database/index.js';
import { SETTINGS_COLLECTION } from '../database/index.js';
import { SanctionsValidationError } from './sanctions-errors.js';

/**
 * Most codes either list may hold. There are about 250 countries, so this
 * leaves room for every one while stopping a runaway request from storing an
 * unbounded array that every location check then scans.
 */
const MAX_LIST_LENGTH = 300;

/**
 * Settings in force before an administrator saves anything. The main switch
 * starts off so deploying the module restricts nobody until someone turns it
 * on; the lists start with the OFAC comprehensive embargoes so turning it on
 * does something useful straight away. Unknown locations start allowed,
 * because a missing country is far more often Tor, a crawler, or a request
 * that bypassed Cloudflare than a visitor in a sanctioned place, and
 * restricting them is a choice the operator makes deliberately. Logging list
 * matches starts on, which logs nothing until the main switch is turned on.
 */
const DEFAULT_SETTINGS: Omit<ISanctionsSettings, 'updatedAt' | 'updatedBy'> = {
    enabled: false,
    restrictUnknownLocation: false,
    countries: [...DEFAULT_SANCTIONED_COUNTRIES],
    regions: [...DEFAULT_SANCTIONED_REGIONS],
    logRestrictedRequests: true,
    logWindowMinutes: SANCTIONS_LOG_LIMITS.windowMinutes.default,
    logMaxPerHour: SANCTIONS_LOG_LIMITS.maxPerHour.default
};

/** The settings the request monitor reads before logging a list match. */
export type ISanctionsLogSettings = Pick<ISanctionsSettings, 'logRestrictedRequests' | 'logWindowMinutes' | 'logMaxPerHour'>;

/** Fields an administrator may change from the Settings tab. */
export interface ISanctionsSettingsPatch {
    /** Turn the location check on or off. */
    enabled?: boolean;
    /** Whether a request with no readable country counts as restricted. */
    restrictUnknownLocation?: boolean;
    /** The whole country list, replacing the stored one. */
    countries?: string[];
    /** The whole region list, replacing the stored one. */
    regions?: string[];
    /** Whether list matches are logged as warnings. */
    logRestrictedRequests?: boolean;
    /** Minutes one source stays quiet after its warning. */
    logWindowMinutes?: number;
    /** Most warnings logged in one clock hour. */
    logMaxPerHour?: number;
}

/** Dependencies injected once at bootstrap. */
export interface ISanctionsServiceDependencies {
    /** Core database service; collection names carry the module prefix. */
    database: IDatabaseService;
    /** Module-scoped logger; every save is recorded with the actor. */
    logger: ISystemLogService;
}

/**
 * Read one header as a single string, taking the first value when it repeats.
 *
 * @param value - The raw header value as a framework exposes it.
 * @returns The first value, or undefined when absent.
 */
function headerValue(value: string | string[] | undefined): string | undefined {
    return Array.isArray(value) ? value[0] : value;
}

/**
 * Describe how a list changed, for the audit log entry a save writes.
 *
 * @param before - The stored list.
 * @param after - The list being saved.
 * @returns The codes added and removed.
 */
function diffList(before: string[], after: string[]): { added: string[]; removed: string[] } {
    return {
        added: after.filter(code => !before.includes(code)),
        removed: before.filter(code => !after.includes(code))
    };
}

/**
 * Singleton implementation of `ISanctionsService`.
 *
 * Follows the `setDependencies()` / `getInstance()` pattern because the cached
 * settings are shared state: the admin save and every component asking about
 * a request must see the same value and the same invalidation.
 */
export class SanctionsService implements ISanctionsService {
    private static instance: SanctionsService | null = null;

    private readonly database: IDatabaseService;
    private readonly logger: ISystemLogService;

    /**
     * The settings being served, or the load in progress. Holding the promise
     * rather than the value means concurrent requests after a save share one
     * database read.
     */
    private cachedSettings: Promise<ISanctionsSettings> | null = null;

    /** Private so construction only happens through `setDependencies`. */
    private constructor(deps: ISanctionsServiceDependencies) {
        this.database = deps.database;
        this.logger = deps.logger;
    }

    /**
     * Wire the singleton. The first call constructs it; later calls are no-ops
     * so bootstrap and tests cannot configure two instances.
     *
     * @param deps - Bootstrap-wired collaborators.
     */
    public static setDependencies(deps: ISanctionsServiceDependencies): void {
        if (!SanctionsService.instance) {
            SanctionsService.instance = new SanctionsService(deps);
        }
    }

    /**
     * Return the configured singleton.
     *
     * @returns The shared service.
     * @throws When `setDependencies` has not run, which is a bootstrap ordering bug.
     */
    public static getInstance(): SanctionsService {
        if (!SanctionsService.instance) {
            throw new Error('SanctionsService.setDependencies() must be called before getInstance()');
        }
        return SanctionsService.instance;
    }

    /** Drop the singleton so each test can wire fresh mocks. */
    public static resetForTests(): void {
        SanctionsService.instance = null;
    }

    /**
     * Discard the cached settings so the next read reloads them. Called after
     * every save, which is what makes a change apply to the next request
     * rather than after a restart.
     */
    public invalidate(): void {
        this.cachedSettings = null;
    }

    /** @inheritdoc */
    public async getPublicConfig(): Promise<ISanctionsPublicConfig> {
        const settings = await this.getCachedSettings();
        return {
            enabled: settings.enabled,
            restrictUnknownLocation: settings.restrictUnknownLocation,
            countries: settings.countries,
            regions: settings.regions
        };
    }

    /**
     * Read the logging settings the request monitor applies, from the same
     * cache as the location check, so the monitor adds no database read per
     * request.
     *
     * @returns Whether to log list matches, the quiet window, and the hourly ceiling.
     */
    public async getLogSettings(): Promise<ISanctionsLogSettings> {
        const settings = await this.getCachedSettings();
        return {
            logRestrictedRequests: settings.logRestrictedRequests,
            logWindowMinutes: settings.logWindowMinutes,
            logMaxPerHour: settings.logMaxPerHour
        };
    }

    /** @inheritdoc */
    public async resolveLocation(
        country: string | null | undefined,
        region: string | null | undefined
    ): Promise<ISanctionsState> {
        return resolveSanctionsState(await this.getPublicConfig(), country, region);
    }

    /** @inheritdoc */
    public async resolveRequest(req: Pick<IHttpRequest, 'headers'>): Promise<ISanctionsState> {
        return this.resolveLocation(
            headerValue(req.headers['cf-ipcountry']),
            headerValue(req.headers[REGION_HEADER])
        );
    }

    /**
     * Read the settings with who saved them last, for the admin page.
     *
     * @returns The settings in their wire form, with defaults for anything never saved.
     */
    public async getSettings(): Promise<ISanctionsSettings> {
        const document = await this.collection().findOne({ key: 'settings' });
        return {
            enabled: document?.enabled ?? DEFAULT_SETTINGS.enabled,
            restrictUnknownLocation: document?.restrictUnknownLocation ?? DEFAULT_SETTINGS.restrictUnknownLocation,
            countries: document?.countries ?? [...DEFAULT_SETTINGS.countries],
            regions: document?.regions ?? [...DEFAULT_SETTINGS.regions],
            logRestrictedRequests: document?.logRestrictedRequests ?? DEFAULT_SETTINGS.logRestrictedRequests,
            logWindowMinutes: document?.logWindowMinutes ?? DEFAULT_SETTINGS.logWindowMinutes,
            logMaxPerHour: document?.logMaxPerHour ?? DEFAULT_SETTINGS.logMaxPerHour,
            updatedAt: document?.updatedAt ? document.updatedAt.toISOString() : null,
            updatedBy: document?.updatedBy ?? null
        };
    }

    /**
     * Change the main switch, the unknown-location rule, either list, or the
     * logging settings.
     *
     * Only the fields the request submitted are written. Writing the whole
     * document would carry the values read a moment earlier back to the
     * database, so a save of the logging window that overlapped a save of the
     * main switch would switch screening off again.
     *
     * Every save is logged as a warning naming the actor and the codes added
     * and removed. Those entries are the record of who changed the list and
     * when, which is what an operator needs to show that the control was
     * maintained.
     *
     * @param patch - Fields to change; a list replaces the stored one whole.
     * @param actor - Who made the change, recorded on the document and in the log.
     * @returns The settings after the change.
     * @throws SanctionsValidationError for a value in the wrong form.
     */
    public async updateSettings(patch: ISanctionsSettingsPatch, actor: string): Promise<ISanctionsSettings> {
        const current = await this.getSettings();
        const changes: Partial<typeof DEFAULT_SETTINGS> = {};

        if (patch.enabled !== undefined) {
            changes.enabled = this.requireBoolean(patch.enabled, 'enabled flag');
        }
        if (patch.restrictUnknownLocation !== undefined) {
            changes.restrictUnknownLocation = this.requireBoolean(patch.restrictUnknownLocation, 'unknown-location flag');
        }
        if (patch.countries !== undefined) {
            changes.countries = this.normalizeList(patch.countries, 'country', code => normalizeCountryCode(code) === code, 'two letters, such as IR');
        }
        if (patch.regions !== undefined) {
            changes.regions = this.normalizeList(patch.regions, 'region', code => REGION_CODE_PATTERN.test(code), 'a country code, a hyphen, and the region, such as UA-43');
        }
        if (patch.logRestrictedRequests !== undefined) {
            changes.logRestrictedRequests = this.requireBoolean(patch.logRestrictedRequests, 'logging flag');
        }
        if (patch.logWindowMinutes !== undefined) {
            changes.logWindowMinutes = this.requireWholeNumber(patch.logWindowMinutes, 'quiet window in minutes', SANCTIONS_LOG_LIMITS.windowMinutes);
        }
        if (patch.logMaxPerHour !== undefined) {
            changes.logMaxPerHour = this.requireWholeNumber(patch.logMaxPerHour, 'warnings per hour', SANCTIONS_LOG_LIMITS.maxPerHour);
        }

        const next: ISanctionsSettings = { ...current, ...changes };

        // The defaults seed the fields this save left out, but only when no
        // document exists yet. Mongo refuses an update naming one field in
        // both operators, so the seed drops whatever `$set` already carries.
        const seed: Partial<typeof DEFAULT_SETTINGS> = { ...DEFAULT_SETTINGS };
        for (const field of Object.keys(changes) as (keyof typeof DEFAULT_SETTINGS)[]) {
            delete seed[field];
        }

        await this.collection().updateOne(
            { key: 'settings' },
            {
                $set: { ...changes, updatedAt: new Date(), updatedBy: actor },
                $setOnInsert: { ...seed, key: 'settings' }
            },
            { upsert: true }
        );
        this.invalidate();

        this.logger.warn({
            actor,
            enabled: next.enabled,
            restrictUnknownLocation: next.restrictUnknownLocation,
            countries: diffList(current.countries, next.countries),
            regions: diffList(current.regions, next.regions),
            logRestrictedRequests: next.logRestrictedRequests,
            logWindowMinutes: next.logWindowMinutes,
            logMaxPerHour: next.logMaxPerHour
        }, next.enabled !== current.enabled
            ? `Sanctions location check switched ${next.enabled ? 'on' : 'off'}`
            : 'Sanctions settings saved');
        return this.getSettings();
    }

    /**
     * Serve the settings from memory, loading them once after each save.
     *
     * @returns The settings every location check and the request monitor read.
     */
    private getCachedSettings(): Promise<ISanctionsSettings> {
        if (!this.cachedSettings) {
            const load = this.getSettings();
            this.cachedSettings = load;
            // A failed load must not stay cached, or one database hiccup would
            // pin every request to that error until the next save.
            load.catch(() => {
                if (this.cachedSettings === load) {
                    this.cachedSettings = null;
                }
            });
        }
        return this.cachedSettings;
    }

    /**
     * Accept only a whole number inside a range, so a fractional or huge value
     * cannot reach the Redis expiry the monitor sets from it.
     *
     * @param value - Candidate value from the request.
     * @param label - Field name used in the error message.
     * @param range - The smallest and largest allowed values.
     * @returns The value.
     * @throws SanctionsValidationError when the value is not a whole number in range.
     */
    private requireWholeNumber(value: unknown, label: string, range: { min: number; max: number }): number {
        if (typeof value !== 'number' || !Number.isInteger(value) || value < range.min || value > range.max) {
            throw new SanctionsValidationError(`Invalid ${label}: expected a whole number from ${range.min} to ${range.max}`);
        }
        return value;
    }

    /**
     * Reject anything but a real boolean, so a string such as `"false"` cannot
     * switch the check on.
     *
     * @param value - Candidate value from the request.
     * @param label - Field name used in the error message.
     * @returns The value.
     * @throws SanctionsValidationError when the value is not a boolean.
     */
    private requireBoolean(value: unknown, label: string): boolean {
        if (typeof value !== 'boolean') {
            throw new SanctionsValidationError(`Invalid ${label}: expected true or false`);
        }
        return value;
    }

    /**
     * Turn a submitted list into the stored form: upper-case, trimmed,
     * de-duplicated, and sorted, so the resolver can compare codes directly
     * and the admin page always shows the list in the same order.
     *
     * @param value - Candidate list from the request.
     * @param label - What one entry is, used in the error message.
     * @param isValid - Test an upper-cased, trimmed entry.
     * @param expected - Plain description of a valid entry, used in the error message.
     * @returns The stored form of the list.
     * @throws SanctionsValidationError when the value is not a list of valid codes or is too long.
     */
    private normalizeList(
        value: unknown,
        label: string,
        isValid: (code: string) => boolean,
        expected: string
    ): string[] {
        if (!Array.isArray(value)) {
            throw new SanctionsValidationError(`Invalid ${label} list: expected a list of codes`);
        }
        const codes = new Set<string>();
        for (const entry of value) {
            const code = typeof entry === 'string' ? entry.trim().toUpperCase() : '';
            if (!isValid(code)) {
                throw new SanctionsValidationError(`Invalid ${label} code "${String(entry)}": expected ${expected}`);
            }
            codes.add(code);
        }
        if (codes.size > MAX_LIST_LENGTH) {
            throw new SanctionsValidationError(`Too many ${label} codes: at most ${MAX_LIST_LENGTH}`);
        }
        return [...codes].sort();
    }

    /** @returns The settings collection. */
    private collection() {
        return this.database.getCollection<ISanctionsSettingsDocument>(SETTINGS_COLLECTION);
    }
}
