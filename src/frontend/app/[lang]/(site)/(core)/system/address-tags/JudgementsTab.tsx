'use client';

/**
 * @fileoverview Judgements panel for /system/address-tags: one address's
 * judgement ledger and the form that appends to it.
 *
 * The ledger records why tags on an address were added, removed, or left
 * alone, so the next investigator, person or agent, does not undo a decision
 * without new evidence. It also holds an automatic entry for every tag change,
 * so what an address was tagged as before can still be read here. This tab is the only place a person reads it; AI
 * agents read it through the `address-tags-get-ledger` tool.
 *
 * Like the other /system address-tags tabs, it fetches over the admin API when
 * an address is chosen rather than SSR-seeding: the SSR + Live Updates mandate
 * covers public-facing content, and the ledger is never public. The chosen
 * address is kept in the URL as `?address=`, so a curator can link straight to
 * an address's ledger.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { ADDRESS_TAG_JUDGEMENT_LIMITS } from '@/types';
import { Stack } from '../../../../../../components/layout';
import { AddressSelector } from '../../../../../../components/ui/AddressSelector';
import { Button } from '../../../../../../components/ui/Button';
import { Panel } from '../../../../../../components/ui/Panel';
import { useToast } from '../../../../../../components/ui/ToastProvider';
import {
    appendAddressJudgement,
    getAddressJudgements,
    type IAddressTagJudgementInput,
    type IAddressTagJudgementView
} from '../../../../../../modules/address-tags';
import { JudgementEntry } from './JudgementEntry';
import { JudgementForm } from './JudgementForm';
import styles from './JudgementsTab.module.scss';
import pageStyles from './page.module.scss';

/** Entries fetched per page of the ledger. */
const PAGE_SIZE = ADDRESS_TAG_JUDGEMENT_LIMITS.pageDefault;

/** Props for the Judgements panel. */
interface IJudgementsTabProps {
    /**
     * The address whose ledger is shown, or null. Held by the page shell
     * rather than this tab, so leaving the tab and coming back keeps it.
     */
    address: string | null;
    /** Choose a different address, or clear the choice. */
    onAddressChange: (address: string | null) => void;
}

/**
 * The Judgements panel: address picker, the ledger newest first, and the
 * append form.
 *
 * @param props - The chosen address and the callback that changes it.
 * @returns The tab.
 */
export function JudgementsTab({ address, onAddressChange }: IJudgementsTabProps) {
    const [judgements, setJudgements] = useState<IAddressTagJudgementView[]>([]);
    const [supersededBy, setSupersededBy] = useState<Record<string, string[]>>({});
    const [total, setTotal] = useState(0);
    const [loading, setLoading] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    const [supersedes, setSupersedes] = useState<string[]>([]);
    // Numbers each ledger request, so a slow response for an address the
    // admin has since moved away from cannot replace the current one.
    const latestRequest = useRef(0);
    // The address currently on screen, readable from inside an awaited
    // callback. A save resolves after the admin may have moved on, and the
    // closure's own `address` is the one the entry was written for rather than
    // the one being shown, so without this ref the reload that follows a save
    // would put the previous address's ledger under the current one's heading.
    const selectedAddress = useRef<string | null>(address);
    const { push } = useToast();

    /**
     * Toast a failure with the server's message, which for a refused entry
     * says exactly which field to fix.
     */
    const notifyError = useCallback((title: string, error: unknown) => {
        push({ tone: 'danger', title, description: error instanceof Error ? error.message : String(error) });
    }, [push]);

    /**
     * Load a page of the chosen address's ledger. The first page replaces the
     * list; a later page is appended for "Show older".
     *
     * @param target - The address to read.
     * @param skip - Entries already shown, or 0 to start over.
     */
    const load = useCallback(async (target: string, skip: number) => {
        const request = latestRequest.current + 1;
        latestRequest.current = request;
        setLoading(true);
        try {
            const page = await getAddressJudgements({ address: target, limit: PAGE_SIZE, skip });
            if (request === latestRequest.current) {
                setJudgements((current) => (skip === 0 ? page.judgements : [...current, ...page.judgements]));
                setSupersededBy((current) => (skip === 0 ? page.supersededBy : { ...current, ...page.supersededBy }));
                setTotal(page.total);
            }
        } catch (error) {
            notifyError('Failed to load judgements', error);
        } finally {
            if (request === latestRequest.current) {
                setLoading(false);
            }
        }
    }, [notifyError]);

    /**
     * Reload whenever the chosen address changes, and keep it in the URL so a
     * refresh or a shared link opens the same ledger.
     *
     * The list is emptied before the new read starts rather than when the
     * reply arrives, so an entry belonging to the previous address is never
     * shown under this one, including when the read fails and nothing arrives
     * to replace it. The request counter is advanced for the same reason, so a
     * read still in flight for the previous address is discarded when it lands.
     */
    useEffect(() => {
        selectedAddress.current = address;
        latestRequest.current += 1;
        setSupersedes([]);
        setJudgements([]);
        setSupersededBy({});
        setTotal(0);
        setLoading(false);
        if (address) {
            void load(address, 0);
            window.history.replaceState(null, '', `/system/address-tags?tab=judgements&address=${encodeURIComponent(address)}`);
        } else {
            window.history.replaceState(null, '', '/system/address-tags?tab=judgements');
        }
    }, [address, load]);

    /**
     * Record the admin's judgement on the chosen address, then reload the
     * first page so the new entry and the entries it revised show their
     * current standing.
     *
     * The address is captured before the request, because the entry is
     * permanent and belongs to the address the admin was reading when they
     * pressed the button. If they pick another address while the save is in
     * flight, the reload and the cleared revise list are skipped, since both
     * describe the previous ledger, and the toast names the address the entry
     * went to, because the admin can no longer see it arrive.
     *
     * @param input - The form's fields.
     * @returns True when the ledger stored the entry.
     */
    const handleSubmit = useCallback(async (input: Omit<IAddressTagJudgementInput, 'address'>): Promise<boolean> => {
        const target = address;
        let stored = false;
        if (target) {
            setSubmitting(true);
            try {
                await appendAddressJudgement({ ...input, address: target });
                stored = true;
                const stillShown = target === selectedAddress.current;
                push({
                    tone: 'success',
                    title: 'Judgement recorded',
                    ...(stillShown ? {} : { description: `Stored on ${target}, which is no longer the address shown.` })
                });
                if (stillShown) {
                    setSupersedes([]);
                    await load(target, 0);
                }
            } catch (error) {
                notifyError('Failed to record judgement', error);
            } finally {
                setSubmitting(false);
            }
        }
        return stored;
    }, [address, load, notifyError, push]);

    /** Add an entry to the list the next judgement revises. */
    const handleRevise = useCallback((id: string) => {
        setSupersedes((current) => (current.includes(id) ? current : [...current, id]));
    }, []);

    /** Drop an entry from the list the next judgement revises. */
    const handleRemoveSupersedes = useCallback((id: string) => {
        setSupersedes((current) => current.filter((item) => item !== id));
    }, []);

    // Automatic change entries are facts rather than decisions, so they are not
    // counted among the judgements that still stand.
    const standingCount = judgements.filter((judgement) => judgement.decision !== 'change' && !supersededBy[judgement.id]?.length).length;

    return (
        <Stack gap="md">
            <Panel title="Address" meta="The ledger is admin-only: it never reaches the public tag reads or ordinary MCP members">
                <AddressSelector value={address} onChange={onAddressChange} aria-label="TRON address whose judgements to show" />
            </Panel>

            {address && (
                <Panel
                    title="Judgement ledger"
                    meta={total === 0 ? 'Nothing recorded yet' : `${total} entries, newest first; ${standingCount} judgements shown still stand`}
                >
                    {judgements.length === 0 ? (
                        <div className={pageStyles.placeholder}>
                            {loading ? 'Loading judgements…' : 'No tag change or judgement has been recorded for this address.'}
                        </div>
                    ) : (
                        <Stack gap="sm">
                            <ol className={styles.entry_list}>
                                {judgements.map((judgement) => (
                                    <JudgementEntry
                                        key={judgement.id}
                                        judgement={judgement}
                                        supersededBy={supersededBy[judgement.id] ?? []}
                                        isRevising={supersedes.includes(judgement.id)}
                                        onRevise={handleRevise}
                                    />
                                ))}
                            </ol>
                            {judgements.length < total && (
                                <div>
                                    <Button
                                        variant="secondary"
                                        icon={<ChevronDown size={16} />}
                                        loading={loading}
                                        onClick={() => void load(address, judgements.length)}
                                    >
                                        Show older
                                    </Button>
                                </div>
                            )}
                        </Stack>
                    )}
                </Panel>
            )}

            {address && (
                <Panel title="Record a judgement" meta="Written under your account, so later readers know a person decided it">
                    {/* Keyed by address so changing address discards the draft
                      * instead of carrying it over. A judgement is permanent,
                      * and reasoning written about one address must never be
                      * submitted against another. */}
                    <JudgementForm
                        key={address}
                        supersedes={supersedes}
                        onRemoveSupersedes={handleRemoveSupersedes}
                        onSubmit={handleSubmit}
                        submitting={submitting}
                    />
                </Panel>
            )}
        </Stack>
    );
}
