'use client';

/**
 * @fileoverview Settings tab of `/system/sanctions`.
 *
 * The main switch turns sanctions screening on for every component that asks
 * the `'sanctions'` service. The unknown-location switch decides how a request
 * with no usable country code is treated. The two lists hold the sanctioned
 * countries and regions. Codes are typed as free text, because pasting a list
 * is the common case, and the form shows which entries the backend would
 * refuse before Save.
 *
 * The logging fields decide whether a request matching a list is logged as a
 * warning on the Logs tab, and how often: once per source per quiet window,
 * with a ceiling per hour.
 *
 * Below the form, "This request" shows what the backend read from the admin's
 * own request, which is how an operator confirms the Cloudflare region header
 * arrives, and "Test a location" previews a decision against the form's
 * unsaved values. Fetches its own data on mount, as every `/system` manager does.
 *
 * @module modules/sanctions/components/admin/SettingsTab
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { RotateCcw, Save } from 'lucide-react';
import type { ISanctionsPublicConfig, ISanctionsSettings, ISanctionsState } from '@/types';
import {
    DEFAULT_SANCTIONED_COUNTRIES,
    DEFAULT_SANCTIONED_REGIONS,
    REGION_CODE_PATTERN,
    SANCTIONS_LOG_LIMITS,
    normalizeCountryCode
} from '@/types';
import { Grid, Stack } from '../../../../components/layout';
import { Panel } from '../../../../components/ui/Panel';
import { Button } from '../../../../components/ui/Button';
import { Input } from '../../../../components/ui/Input';
import { Textarea } from '../../../../components/ui/Textarea';
import { Switch } from '../../../../components/ui/Switch';
import { Field } from '../../../../components/ui/Field';
import { ClientTime } from '../../../../components/ui/ClientTime';
import { useToast } from '../../../../components/ui/ToastProvider';
import { checkSanctionsRequest, getSanctionsSettings, updateSanctionsSettings } from '../../api/client';
import { parseCodeList } from '../../lib/parseCodeList';
import { RequestCheckPanel } from './RequestCheckPanel';
import { LocationTestPanel } from './LocationTestPanel';
import styles from './SettingsTab.module.scss';

/** Rows the list fields open with; enough for the default lists without scrolling. */
const LIST_ROWS = 4;

/**
 * Whether a code is a usable country code. `XX` and `T1` are Cloudflare's
 * "unknown" and "Tor" markers, which normalize to null and so fail here.
 */
function isCountryCode(code: string): boolean {
    return normalizeCountryCode(code) === code;
}

/** Whether a code is a full region code such as `UA-43`. */
function isRegionCode(code: string): boolean {
    return REGION_CODE_PATTERN.test(code);
}

/** Show a list in the text field, one comma-separated line. */
function formatList(codes: readonly string[]): string {
    return codes.join(', ');
}

/** Whether two sorted lists hold the same codes, so an untouched list does not count as a change. */
function sameList(a: readonly string[], b: readonly string[]): boolean {
    return a.length === b.length && a.every((code, index) => code === b[index]);
}

/**
 * Word the entries a list field would refuse.
 *
 * @param invalid - The refused entries.
 * @param kind - What the field expects, for the message.
 * @returns The message, or undefined when nothing is refused.
 */
function listError(invalid: string[], kind: string): string | undefined {
    return invalid.length === 0 ? undefined : `Not ${kind}: ${invalid.join(', ')}.`;
}

/**
 * Read a number field as a whole number inside its allowed range, matching
 * what the backend accepts, so Save is disabled before the backend would refuse.
 *
 * @param text - The field's text.
 * @param range - The smallest and largest allowed values.
 * @returns The number, or null when the text is not a whole number in range.
 */
function parseWholeNumber(text: string, range: { min: number; max: number }): number | null {
    const value = Number(text.trim());
    return text.trim() !== '' && Number.isInteger(value) && value >= range.min && value <= range.max ? value : null;
}

/**
 * The Settings tab.
 *
 * @returns The tab content.
 */
export function SettingsTab() {
    const [settings, setSettings] = useState<ISanctionsSettings | null>(null);
    const [requestState, setRequestState] = useState<ISanctionsState | null>(null);
    const [enabled, setEnabled] = useState(false);
    const [restrictUnknown, setRestrictUnknown] = useState(false);
    const [countriesText, setCountriesText] = useState('');
    const [regionsText, setRegionsText] = useState('');
    const [logEnabled, setLogEnabled] = useState(true);
    const [logWindowText, setLogWindowText] = useState(String(SANCTIONS_LOG_LIMITS.windowMinutes.default));
    const [logMaxText, setLogMaxText] = useState(String(SANCTIONS_LOG_LIMITS.maxPerHour.default));
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [checking, setChecking] = useState(false);
    const { push } = useToast();

    /**
     * Put saved settings into the form, so the fields show what is stored.
     *
     * @param next - Settings returned by the backend.
     */
    const apply = useCallback((next: ISanctionsSettings) => {
        setSettings(next);
        setEnabled(next.enabled);
        setRestrictUnknown(next.restrictUnknownLocation);
        setCountriesText(formatList(next.countries));
        setRegionsText(formatList(next.regions));
        setLogEnabled(next.logRestrictedRequests);
        setLogWindowText(String(next.logWindowMinutes));
        setLogMaxText(String(next.logMaxPerHour));
    }, []);

    /**
     * Ask the backend how it classifies this request. A failure leaves the
     * panel saying so rather than hiding the settings form.
     */
    const runCheck = useCallback(async () => {
        setChecking(true);
        try {
            setRequestState(await checkSanctionsRequest());
        } catch {
            setRequestState(null);
        } finally {
            setChecking(false);
        }
    }, []);

    /** Load the settings and check this request together when the tab opens. */
    const load = useCallback(async () => {
        setLoading(true);
        try {
            const [next] = await Promise.all([getSanctionsSettings(), runCheck()]);
            apply(next);
        } catch (error) {
            push({ tone: 'danger', title: 'Could not load sanctions settings', description: error instanceof Error ? error.message : String(error) });
        } finally {
            setLoading(false);
        }
    }, [apply, push, runCheck]);

    useEffect(() => {
        void load();
    }, [load]);

    const countries = useMemo(() => parseCodeList(countriesText, isCountryCode), [countriesText]);
    const regions = useMemo(() => parseCodeList(regionsText, isRegionCode), [regionsText]);
    const countriesError = listError(countries.invalid, 'two-letter country codes');
    const regionsError = listError(regions.invalid, 'region codes like UA-43');
    const { windowMinutes: windowRange, maxPerHour: maxRange } = SANCTIONS_LOG_LIMITS;
    const logWindow = parseWholeNumber(logWindowText, windowRange);
    const logMax = parseWholeNumber(logMaxText, maxRange);
    // The two number fields are disabled while logging is off, so an
    // unusable value in one of them must not block Save. `handleSave` omits a
    // null number from the patch and the backend keeps the value it has stored.
    const logWindowError = logEnabled && logWindow === null ? `A whole number from ${windowRange.min} to ${windowRange.max}.` : undefined;
    const logMaxError = logEnabled && logMax === null ? `A whole number from ${maxRange.min} to ${maxRange.max}.` : undefined;
    const formInvalid = countriesError !== undefined || regionsError !== undefined || logWindowError !== undefined || logMaxError !== undefined;

    /** The settings as the form holds them, for the tester and the save. */
    const formConfig = useMemo<ISanctionsPublicConfig>(() => ({
        enabled,
        restrictUnknownLocation: restrictUnknown,
        countries: countries.codes,
        regions: regions.codes
    }), [countries.codes, enabled, regions.codes, restrictUnknown]);

    const dirty = settings !== null && (
        enabled !== settings.enabled
        || restrictUnknown !== settings.restrictUnknownLocation
        || !sameList(countries.codes, settings.countries)
        || !sameList(regions.codes, settings.regions)
        || logEnabled !== settings.logRestrictedRequests
        || logWindow !== settings.logWindowMinutes
        || logMax !== settings.logMaxPerHour
    );

    /**
     * Save the switches, both lists, and the logging fields together, then
     * check this request again, because the decision shown there follows the
     * saved settings. While logging is off a number field is not validated, so
     * it may be null here; omitting it from the patch leaves the stored value
     * in place.
     */
    const handleSave = useCallback(async () => {
        setSaving(true);
        try {
            apply(await updateSanctionsSettings({
                ...formConfig,
                logRestrictedRequests: logEnabled,
                logWindowMinutes: logWindow ?? undefined,
                logMaxPerHour: logMax ?? undefined
            }));
            push({ tone: 'success', title: 'Sanctions settings saved', description: 'The change applies to the next request.' });
            void runCheck();
        } catch (error) {
            push({ tone: 'danger', title: 'Could not save sanctions settings', description: error instanceof Error ? error.message : String(error) });
        } finally {
            setSaving(false);
        }
    }, [apply, formConfig, logEnabled, logMax, logWindow, push, runCheck]);

    /** Put the shipped lists back in the form, leaving the save to the admin. */
    const handleRestoreDefaults = useCallback(() => {
        setCountriesText(formatList(DEFAULT_SANCTIONED_COUNTRIES));
        setRegionsText(formatList(DEFAULT_SANCTIONED_REGIONS));
    }, []);

    return (
        <Stack gap="md">
            <Panel
                title="Sanctions screening"
                meta={settings?.updatedAt ? <>Saved <ClientTime date={settings.updatedAt} format="relative" /></> : 'Never saved'}
                actions={settings && (
                    <Button
                        variant="primary"
                        loading={saving}
                        disabled={!dirty || formInvalid}
                        onClick={() => void handleSave()}
                        icon={<Save size={16} />}
                    >
                        Save settings
                    </Button>
                )}
            >
                {loading || !settings ? (
                    <p className="text-muted">Loading settings…</p>
                ) : (
                    <Stack gap="md">
                        <Field
                            inline
                            label="Screening"
                            htmlFor="sanctions-enabled"
                            hint={enabled
                                ? 'On. Components that ask the sanctions service treat visitors from the listed places as restricted.'
                                : 'Off. Nothing is restricted, whatever the lists hold.'}
                        >
                            <Switch id="sanctions-enabled" on={enabled} onChange={setEnabled} aria-label="Screening" />
                        </Field>
                        <Field
                            inline
                            label="Restrict unknown locations"
                            htmlFor="sanctions-unknown"
                            hint={restrictUnknown
                                ? 'On. A request with no country, from Tor, or that did not pass through Cloudflare is restricted.'
                                : 'Off. A request with no country, from Tor, or that did not pass through Cloudflare is allowed.'}
                        >
                            <Switch id="sanctions-unknown" on={restrictUnknown} onChange={setRestrictUnknown} aria-label="Restrict unknown locations" />
                        </Field>
                        <div className={styles.field_grid}>
                            <Field
                                label="Sanctioned countries"
                                htmlFor="sanctions-countries"
                                hint="Two-letter codes separated by commas, spaces, or new lines."
                                error={countriesError}
                            >
                                <Textarea
                                    id="sanctions-countries"
                                    className={styles.code_list}
                                    rows={LIST_ROWS}
                                    value={countriesText}
                                    invalid={countriesError !== undefined}
                                    spellCheck={false}
                                    onChange={event => setCountriesText(event.target.value)}
                                />
                            </Field>
                            <Field
                                label="Sanctioned regions"
                                htmlFor="sanctions-regions"
                                hint="Full region codes, country first, such as UA-43 for Crimea. Matched only when Cloudflare sends the region header."
                                error={regionsError}
                            >
                                <Textarea
                                    id="sanctions-regions"
                                    className={styles.code_list}
                                    rows={LIST_ROWS}
                                    value={regionsText}
                                    invalid={regionsError !== undefined}
                                    spellCheck={false}
                                    onChange={event => setRegionsText(event.target.value)}
                                />
                            </Field>
                        </div>
                        <Field
                            inline
                            hint="Puts the lists this module ships with back in the form: Cuba, Iran, North Korea, and the occupied regions of Ukraine. Nothing changes until you save."
                        >
                            <Button variant="ghost" onClick={handleRestoreDefaults} icon={<RotateCcw size={16} />}>
                                Restore default lists
                            </Button>
                        </Field>
                        <Field
                            inline
                            label="Log restricted requests"
                            htmlFor="sanctions-log"
                            hint={logEnabled
                                ? 'On. A request from a listed country or region is logged as a warning on the Logs tab, once per network range in each quiet window. The log holds a hashed network range, never an address. Only list matches are logged, never unknown locations.'
                                : 'Off. Requests from listed places are still restricted, but not logged.'}
                        >
                            <Switch id="sanctions-log" on={logEnabled} onChange={setLogEnabled} aria-label="Log restricted requests" />
                        </Field>
                        <div className={styles.field_grid}>
                            <Field
                                label="Quiet window (minutes)"
                                htmlFor="sanctions-log-window"
                                hint="After a source is logged, its further requests log nothing for this long. One page load sends many requests."
                                error={logWindowError}
                            >
                                <Input
                                    id="sanctions-log-window"
                                    type="number"
                                    inputMode="numeric"
                                    min={windowRange.min}
                                    max={windowRange.max}
                                    step={1}
                                    value={logWindowText}
                                    invalid={logWindowError !== undefined}
                                    disabled={!logEnabled}
                                    onChange={event => setLogWindowText(event.target.value)}
                                />
                            </Field>
                            <Field
                                label="Warnings per hour"
                                htmlFor="sanctions-log-max"
                                hint="Most warnings logged in one clock hour across every source. The first one over the limit says the rest are suppressed."
                                error={logMaxError}
                            >
                                <Input
                                    id="sanctions-log-max"
                                    type="number"
                                    inputMode="numeric"
                                    min={maxRange.min}
                                    max={maxRange.max}
                                    step={1}
                                    value={logMaxText}
                                    invalid={logMaxError !== undefined}
                                    disabled={!logEnabled}
                                    onChange={event => setLogMaxText(event.target.value)}
                                />
                            </Field>
                        </div>
                    </Stack>
                )}
            </Panel>

            {/* Two short panels share a row while there is room for both, and
                stack on a phone. */}
            <Grid columns="responsive" gap="sm">
                <RequestCheckPanel
                    state={requestState}
                    screeningEnabled={settings?.enabled ?? false}
                    checking={checking}
                    onRefresh={() => void runCheck()}
                />
                <LocationTestPanel config={formConfig} />
            </Grid>
        </Stack>
    );
}
