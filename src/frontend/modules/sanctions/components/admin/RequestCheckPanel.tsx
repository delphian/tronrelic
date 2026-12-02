'use client';

/**
 * @fileoverview "This request" panel on `/system/sanctions`.
 *
 * Shows what the backend read from the admin's own request: the country from
 * Cloudflare's `cf-ipcountry` header, the region from the `x-client-region`
 * header a zone Transform Rule adds, and the decision the saved settings give.
 * This is the only place an operator can confirm the region header arrives.
 * Without it the region list matches nothing and nothing says so.
 *
 * @module modules/sanctions/components/admin/RequestCheckPanel
 */

import { RefreshCcw } from 'lucide-react';
import type { ISanctionsState } from '@/types';
import { Panel } from '../../../../components/ui/Panel';
import { Button } from '../../../../components/ui/Button';
import { Badge } from '../../../../components/ui/Badge';
import { FigureList } from '../../../../components/ui/FigureList';
import { describeSanctionsState } from '../../lib/describeSanctionsState';

/** Props for the panel. */
interface IRequestCheckPanelProps {
    /** The backend's answer for this request, or null before it loads or when it failed. */
    state: ISanctionsState | null;
    /** Whether the saved main switch is on, which decides whether the decision means anything. */
    screeningEnabled: boolean;
    /** True while a check is in flight, so the button shows it is working. */
    checking: boolean;
    /** Ask the backend again, for example after creating the Transform Rule. */
    onRefresh: () => void;
}

/**
 * Explain a missing region, which has two causes an operator fixes in different places.
 *
 * @param state - The backend's answer.
 * @returns A note for the region row, or undefined when the region arrived.
 */
function regionNote(state: ISanctionsState): string | undefined {
    let note: string | undefined;
    if (state.region === null) {
        note = state.country === null
            ? 'No country, so no region can be read.'
            : 'The x-client-region header did not arrive, or was not a region of this country. Check the Cloudflare Transform Rule.';
    }
    return note;
}

/**
 * The panel.
 *
 * @param props - The answer, the saved switch, and the refresh action.
 * @returns The panel.
 */
export function RequestCheckPanel({ state, screeningEnabled, checking, onRefresh }: IRequestCheckPanelProps) {
    const decision = state ? describeSanctionsState(state) : null;
    return (
        <Panel
            title="This request"
            meta="What the backend read from your own request, under the saved settings."
            actions={
                <Button variant="ghost" loading={checking} onClick={onRefresh} icon={<RefreshCcw size={16} />}>
                    Check again
                </Button>
            }
        >
            {state && decision ? (
                <FigureList
                    label="This request"
                    columns="single"
                    rows={[
                        {
                            key: 'country',
                            label: 'Country',
                            value: state.country ?? 'Unknown',
                            note: state.country === null ? 'cf-ipcountry was missing, XX, or T1 (Tor).' : undefined
                        },
                        { key: 'region', label: 'Region', value: state.region ?? 'Not received', note: regionNote(state) },
                        {
                            key: 'decision',
                            label: 'Decision',
                            value: <Badge tone={decision.tone} size="sm">{decision.label}</Badge>,
                            note: screeningEnabled ? undefined : 'Screening is off, so nothing is restricted.'
                        }
                    ]}
                />
            ) : (
                <p className="text-muted">{checking ? 'Checking…' : 'This request could not be checked.'}</p>
            )}
        </Panel>
    );
}
