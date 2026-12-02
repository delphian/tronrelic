'use client';

/**
 * @fileoverview "Test a location" panel on `/system/sanctions`.
 *
 * Lets an operator type a country and region and see the decision before
 * saving, so a change to the lists can be checked without a VPN. It runs the
 * same `resolveSanctionsState` function the backend runs, against the values
 * currently in the form rather than the saved ones, so the preview cannot
 * disagree with what the backend will do once the form is saved.
 *
 * @module modules/sanctions/components/admin/LocationTestPanel
 */

import { useState } from 'react';
import type { ISanctionsPublicConfig } from '@/types';
import { resolveSanctionsState } from '@/types';
import { Stack } from '../../../../components/layout';
import { Panel } from '../../../../components/ui/Panel';
import { Input } from '../../../../components/ui/Input';
import { Field } from '../../../../components/ui/Field';
import { Badge } from '../../../../components/ui/Badge';
import { describeSanctionsState } from '../../lib/describeSanctionsState';
import styles from './SettingsTab.module.scss';

/** Props for the panel. */
interface ILocationTestPanelProps {
    /** The settings as they stand in the form, saved or not. */
    config: ISanctionsPublicConfig;
}

/**
 * The panel.
 *
 * @param props - The form's current settings.
 * @returns The panel.
 */
export function LocationTestPanel({ config }: ILocationTestPanelProps) {
    const [country, setCountry] = useState('');
    const [region, setRegion] = useState('');
    const decision = describeSanctionsState(resolveSanctionsState(config, country, region));

    return (
        <Panel title="Test a location" meta="Uses the settings in the form above, including unsaved changes.">
            <Stack gap="sm">
                <div className={styles.field_grid}>
                    <Field label="Country" htmlFor="sanctions-test-country" hint="As Cloudflare sends it, such as IR. Leave empty to test an unknown location.">
                        <Input
                            id="sanctions-test-country"
                            value={country}
                            placeholder="IR"
                            onChange={event => setCountry(event.target.value)}
                        />
                    </Field>
                    <Field label="Region" htmlFor="sanctions-test-region" hint="The bare code, such as 43, or the full code, such as UA-43.">
                        <Input
                            id="sanctions-test-region"
                            value={region}
                            placeholder="43"
                            onChange={event => setRegion(event.target.value)}
                        />
                    </Field>
                </div>
                <p aria-live="polite">
                    <Badge tone={decision.tone} size="sm">{decision.label}</Badge>
                    {!config.enabled && <span className="text-muted"> Screening is off in the form, so nothing is restricted.</span>}
                </p>
            </Stack>
        </Panel>
    );
}
