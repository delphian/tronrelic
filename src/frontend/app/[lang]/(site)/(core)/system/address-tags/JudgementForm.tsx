'use client';

/**
 * @fileoverview The form on the Judgements tab of /system/address-tags that
 * appends an admin's judgement to the selected address's ledger.
 *
 * Entries are permanent, so the form says so beside the submit button, and it
 * revises an earlier entry only through the supersedes list the ledger's
 * Revise buttons fill, never by editing it. The backend validates every field
 * again; the checks here only stop an operator before a request that would be
 * refused.
 */

import { useCallback, useId, useState } from 'react';
import { Plus, Save, Trash2, X } from 'lucide-react';
import {
    ADDRESS_TAG_JUDGEMENT_CONFIDENCES,
    ADDRESS_TAG_JUDGEMENT_DECISIONS,
    ADDRESS_TAG_JUDGEMENT_EVIDENCE_KINDS,
    ADDRESS_TAG_JUDGEMENT_LIMITS
} from '@/types';
import type { AddressTagJudgementConfidence, AddressTagJudgementDecision, AddressTagJudgementEvidenceKind } from '@/types';
import { Stack } from '../../../../../../components/layout';
import { Button } from '../../../../../../components/ui/Button';
import { Field } from '../../../../../../components/ui/Field';
import { Input } from '../../../../../../components/ui/Input';
import { Select } from '../../../../../../components/ui/Select';
import { Textarea } from '../../../../../../components/ui/Textarea';
import type { IAddressTagJudgementInput } from '../../../../../../modules/address-tags';
import styles from './JudgementsTab.module.scss';

/** One evidence row as the form holds it, before blank rows are dropped. */
interface IEvidenceDraft {
    /** Stable key for the row, so removing one does not reset its neighbours. */
    key: number;
    kind: AddressTagJudgementEvidenceKind;
    ref: string;
    note: string;
}

/** What each decision means, shown under the decision field so an operator picks the right word. */
const DECISION_HINTS: Record<AddressTagJudgementDecision, string> = {
    assert: 'The tags belong on this address.',
    withdraw: 'The tags do not belong on this address.',
    hedge: 'The evidence does not settle it. Say what would.',
    challenge: 'Disputes an earlier judgement or a current tag without settling it.',
    note: 'An observation about the address that decides nothing about a tag.'
};

/** Split the comma-separated tags field into distinct trimmed tags. */
function parseTags(text: string): string[] {
    return [...new Set(text.split(',').map((tag) => tag.trim()).filter((tag) => tag.length > 0))];
}

/** Props for the judgement form. */
interface IJudgementFormProps {
    /** Ids of earlier entries this judgement will revise, chosen with the ledger's Revise buttons. */
    supersedes: string[];
    /** Drop one id from the supersedes list. */
    onRemoveSupersedes: (id: string) => void;
    /** Send the judgement; resolves true when it was stored, so the form can clear. */
    onSubmit: (input: Omit<IAddressTagJudgementInput, 'address'>) => Promise<boolean>;
    /** Whether a submission is in flight, which disables the form. */
    submitting: boolean;
}

/**
 * The append form: tags, decision, confidence, reasoning, evidence rows, and
 * the revised entries.
 *
 * @param props - The supersedes list, its remove callback, the submit callback, and the busy flag.
 * @returns The form.
 */
export function JudgementForm({ supersedes, onRemoveSupersedes, onSubmit, submitting }: IJudgementFormProps) {
    const baseId = useId();
    const [tagsText, setTagsText] = useState('');
    const [decision, setDecision] = useState<AddressTagJudgementDecision>('note');
    const [confidence, setConfidence] = useState<AddressTagJudgementConfidence>('medium');
    const [reasoning, setReasoning] = useState('');
    const [evidence, setEvidence] = useState<IEvidenceDraft[]>([]);
    const [nextKey, setNextKey] = useState(0);
    const [attempted, setAttempted] = useState(false);

    const tags = parseTags(tagsText);
    const needsTags = decision === 'assert' || decision === 'withdraw';
    const tagsError = needsTags && tags.length === 0
        ? `A ${decision} judgement must name at least one tag.`
        : tags.length > ADDRESS_TAG_JUDGEMENT_LIMITS.tagsMax ? `At most ${ADDRESS_TAG_JUDGEMENT_LIMITS.tagsMax} tags.` : undefined;
    const reasoningError = reasoning.trim().length === 0 ? 'Say why.' : undefined;

    /** Add an empty evidence row. */
    const addEvidence = useCallback(() => {
        setEvidence((rows) => [...rows, { key: nextKey, kind: 'transaction', ref: '', note: '' }]);
        setNextKey((key) => key + 1);
    }, [nextKey]);

    /**
     * Change one field of one evidence row.
     *
     * @param key - The row's key.
     * @param patch - The fields to change.
     */
    const updateEvidence = useCallback((key: number, patch: Partial<IEvidenceDraft>) => {
        setEvidence((rows) => rows.map((row) => (row.key === key ? { ...row, ...patch } : row)));
    }, []);

    /**
     * Submit the judgement, dropping evidence rows left blank, and clear the
     * form once the ledger has stored it.
     */
    const handleSubmit = useCallback(async () => {
        setAttempted(true);
        if (!tagsError && !reasoningError) {
            const stored = await onSubmit({
                tags,
                decision,
                confidence,
                reasoning: reasoning.trim(),
                evidence: evidence
                    .filter((row) => row.ref.trim().length > 0)
                    .map((row) => ({ kind: row.kind, ref: row.ref.trim(), ...(row.note.trim() ? { note: row.note.trim() } : {}) })),
                supersedes
            });
            if (stored) {
                setTagsText('');
                setReasoning('');
                setEvidence([]);
                setAttempted(false);
            }
        }
    }, [confidence, decision, evidence, onSubmit, reasoning, reasoningError, supersedes, tags, tagsError]);

    return (
        <Stack gap="sm">
            <div className={styles.form_row}>
                <Field label="Decision" htmlFor={`${baseId}-decision`} hint={DECISION_HINTS[decision]} className={styles.form_field}>
                    <Select
                        id={`${baseId}-decision`}
                        value={decision}
                        onChange={(event) => setDecision(event.target.value as AddressTagJudgementDecision)}
                        disabled={submitting}
                    >
                        {ADDRESS_TAG_JUDGEMENT_DECISIONS.map((value) => <option key={value} value={value}>{value}</option>)}
                    </Select>
                </Field>
                <Field label="Confidence" htmlFor={`${baseId}-confidence`} className={styles.form_field}>
                    <Select
                        id={`${baseId}-confidence`}
                        value={confidence}
                        onChange={(event) => setConfidence(event.target.value as AddressTagJudgementConfidence)}
                        disabled={submitting}
                    >
                        {ADDRESS_TAG_JUDGEMENT_CONFIDENCES.map((value) => <option key={value} value={value}>{value}</option>)}
                    </Select>
                </Field>
                <Field
                    label="Tags"
                    htmlFor={`${baseId}-tags`}
                    hint="Comma separated. Machine tags such as market: may be named here."
                    error={attempted ? tagsError : undefined}
                    className={styles.form_field_wide}
                >
                    <Input
                        id={`${baseId}-tags`}
                        value={tagsText}
                        onChange={(event) => setTagsText(event.target.value)}
                        placeholder="exchange:hot-wallet"
                        disabled={submitting}
                        invalid={attempted && tagsError !== undefined}
                    />
                </Field>
            </div>

            <Field
                label="Reasoning"
                htmlFor={`${baseId}-reasoning`}
                hint="What the evidence shows, what it does not show, and what would change the decision."
                error={attempted ? reasoningError : undefined}
            >
                <Textarea
                    id={`${baseId}-reasoning`}
                    rows={4}
                    value={reasoning}
                    maxLength={ADDRESS_TAG_JUDGEMENT_LIMITS.reasoningMaxLength}
                    onChange={(event) => setReasoning(event.target.value)}
                    disabled={submitting}
                    invalid={attempted && reasoningError !== undefined}
                />
            </Field>

            {evidence.map((row, index) => (
                <div key={row.key} className={styles.evidence_row}>
                    <Select
                        aria-label={`Evidence ${index + 1} kind`}
                        value={row.kind}
                        onChange={(event) => updateEvidence(row.key, { kind: event.target.value as AddressTagJudgementEvidenceKind })}
                        disabled={submitting}
                        className={styles.evidence_kind}
                    >
                        {ADDRESS_TAG_JUDGEMENT_EVIDENCE_KINDS.map((value) => <option key={value} value={value}>{value}</option>)}
                    </Select>
                    <Input
                        aria-label={`Evidence ${index + 1} reference`}
                        value={row.ref}
                        maxLength={ADDRESS_TAG_JUDGEMENT_LIMITS.evidenceRefMaxLength}
                        onChange={(event) => updateEvidence(row.key, { ref: event.target.value })}
                        placeholder="Transaction hash, address, URL, or description"
                        disabled={submitting}
                        className={styles.evidence_input}
                    />
                    <Input
                        aria-label={`Evidence ${index + 1} note`}
                        value={row.note}
                        maxLength={ADDRESS_TAG_JUDGEMENT_LIMITS.evidenceNoteMaxLength}
                        onChange={(event) => updateEvidence(row.key, { note: event.target.value })}
                        placeholder="What it shows"
                        disabled={submitting}
                        className={styles.evidence_input}
                    />
                    <Button
                        variant="ghost"
                        icon={<Trash2 size={16} />}
                        onClick={() => setEvidence((rows) => rows.filter((item) => item.key !== row.key))}
                        disabled={submitting}
                        aria-label={`Remove evidence ${index + 1}`}
                    />
                </div>
            ))}

            {supersedes.length > 0 && (
                <div className={styles.badge_row}>
                    <span className={styles.form_note}>Revises</span>
                    {supersedes.map((id) => (
                        <button
                            key={id}
                            type="button"
                            className="chip"
                            title={id}
                            onClick={() => onRemoveSupersedes(id)}
                            disabled={submitting}
                            aria-label={`Stop revising judgement ${id.slice(0, 8)}`}
                        >
                            #{id.slice(0, 8)} <X size={14} />
                        </button>
                    ))}
                </div>
            )}

            <div className={styles.form_actions}>
                <Button
                    variant="secondary"
                    icon={<Plus size={16} />}
                    onClick={addEvidence}
                    disabled={submitting || evidence.length >= ADDRESS_TAG_JUDGEMENT_LIMITS.evidenceMax}
                >
                    Add evidence
                </Button>
                <span className={styles.form_note}>Judgements are permanent. Revise one by recording another.</span>
                <Button variant="primary" icon={<Save size={16} />} loading={submitting} onClick={() => void handleSubmit()}>
                    Record judgement
                </Button>
            </div>
        </Stack>
    );
}
