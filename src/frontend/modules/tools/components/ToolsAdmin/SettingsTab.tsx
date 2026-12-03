/**
 * @fileoverview The Settings tab of `/system/tools`.
 *
 * Holds the counterparty check's one setting: whether it asks TronScan for
 * the account's fraud and blacklist flags. That lookup needs two more things
 * that live elsewhere, the TronScan vendor switched on and its API key set,
 * both on `/system/system` → Configuration. The tab shows those two beside
 * the switch, so an admin can see why the TronScan row of a check reads
 * "not set up" without opening another page to find out.
 *
 * The switch saves the moment it changes, since there is nothing else on the
 * form to save with it.
 */
'use client';

import { useCallback, useState } from 'react';
import type { ICounterpartyCheckAdminStatus } from '@/types';
import { Panel } from '../../../../components/ui/Panel';
import { Field } from '../../../../components/ui/Field';
import { Switch } from '../../../../components/ui/Switch';
import { FigureList } from '../../../../components/ui/FigureList';
import { SiteLink } from '../../../../components/ui/SiteLink';
import { Stack } from '../../../../components/layout';
import { useToast } from '../../../../components/ui/ToastProvider';
import { updateCounterpartySettings } from '../../api/counterpartySettings';

/** Props for {@link SettingsTab}. */
interface ISettingsTabProps {
    /**
     * The status read on the server, so the tab opens with data; null when
     * the server read failed.
     */
    status: ICounterpartyCheckAdminStatus | null;
    /**
     * Hand a status the backend has just returned back to the shell, which
     * owns it so a saved change survives a tab switch.
     */
    onStatusUpdated: (status: ICounterpartyCheckAdminStatus) => void;
}

/**
 * Say what the TronScan row of a signed-in check will show, given the
 * switch and the vendor state, so the admin does not have to work it out
 * from three separate settings.
 *
 * @param status - The current status.
 * @returns One sentence describing the effective behaviour.
 */
function describeEffect(status: ICounterpartyCheckAdminStatus): string {
    let effect: string;
    if (!status.settings.tronScanEnabled) {
        effect = 'Off. The TronScan row of every check says an administrator switched it off.';
    } else if (!status.tronScanVendorEnabled) {
        effect = 'On, but the TronScan vendor is disabled, so the TronScan row still says an administrator switched it off. Enable the vendor in System → Configuration.';
    } else if (!status.tronScanKeyConfigured) {
        effect = 'On, but the TronScan vendor has no API key, so the TronScan row says the check is not set up. Add the key in System → Configuration.';
    } else {
        effect = 'On. Signed-in checks ask TronScan whether the address is blacklisted, linked to fraud, or sends spam.';
    }
    return effect;
}

/**
 * Settings tab: the counterparty check's TronScan switch and the vendor state behind it.
 *
 * @param props - The server-read status and the callback that records a saved one.
 * @returns The tab panel.
 */
export function SettingsTab({ status, onStatusUpdated }: ISettingsTabProps) {
    const [saving, setSaving] = useState(false);
    const { push } = useToast();

    /**
     * Save the TronScan switch as soon as it changes.
     *
     * @param next - The switch's new position.
     */
    const handleTronScanChange = useCallback(async (next: boolean) => {
        setSaving(true);
        try {
            onStatusUpdated(await updateCounterpartySettings({ tronScanEnabled: next }));
            push({ tone: 'success', title: next ? 'TronScan lookup switched on' : 'TronScan lookup switched off' });
        } catch (error) {
            push({ tone: 'danger', title: 'Could not save the setting', description: error instanceof Error ? error.message : String(error) });
        } finally {
            setSaving(false);
        }
    }, [onStatusUpdated, push]);

    return (
        <Panel
            title="Counterparty check"
            meta="Checks an address before a visitor sends money to it or receives money from it."
            actions={<SiteLink href="/system/system?tab=config">System → Configuration</SiteLink>}
        >
            {status === null ? (
                <p className="text-muted">The settings could not be loaded. Reload the page to try again.</p>
            ) : (
                <Stack gap="md">
                    <Field
                        inline
                        label="Ask TronScan for account flags"
                        htmlFor="counterparty-tronscan"
                        hint={describeEffect(status)}
                    >
                        <Switch
                            id="counterparty-tronscan"
                            on={status.settings.tronScanEnabled}
                            onChange={next => void handleTronScanChange(next)}
                            disabled={saving}
                            aria-label="Ask TronScan for account flags"
                        />
                    </Field>
                    {/* The vendor and its key are edited on System →
                        Configuration, which the panel header links to. */}
                    <FigureList
                        label="TronScan vendor"
                        columns="single"
                        rows={[
                            { key: 'vendor', label: 'TronScan vendor', value: status.tronScanVendorEnabled ? 'Enabled' : 'Disabled' },
                            { key: 'key', label: 'TronScan API key', value: status.tronScanKeyConfigured ? 'Set' : 'Not set' }
                        ]}
                    />
                </Stack>
            )}
        </Panel>
    );
}
