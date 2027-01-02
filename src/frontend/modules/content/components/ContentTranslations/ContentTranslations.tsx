'use client';

/**
 * @fileoverview The translation editor for one managed content item, whatever
 * its type.
 *
 * Core manages translations for every translatable content type, so the editor
 * is core's too. It is built from the field list the type declares: one input
 * per translatable field, with the English value beside it. A content type's
 * admin page mounts it for one item — `/system/pages` opens it from a page's
 * Translations button — and keeps its own editor for the English original.
 *
 * An item is served in a language only while it has a published translation
 * into it, so this is also where an administrator opts an item into a
 * language. A signed-in admin's save is live at once. A translation proposed
 * by anyone else, such as an AI agent, waits in the curation queue; the editor
 * shows it so the admin knows that saving here replaces it and closes its
 * review, and can start from the proposed text instead.
 *
 * A translation can be marked custom: kept for its own readers, for cultural
 * or search reasons, rather than in step with the English. A custom version is
 * never flagged stale, and carries a tick on its language badge instead.
 *
 * "Translate all" does what an admin otherwise repeats per language: switch
 * Published on, press Suggest, and save. After a confirmation it runs every
 * enabled language that is missing or stale, one at a time, with a toast as
 * each one is saved.
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { AlertCircle, Archive, ArrowLeft, Check, Edit, Eye, Inbox, Languages, Plus, RotateCcw, Save, Sparkles, Square, Trash2, X } from 'lucide-react';
import type {
    IContentTranslation,
    IContentTranslationProposal,
    IContentTranslationsProps,
    IContentTranslationSource,
    IContentTranslationSuggestion,
    ILanguage,
    ITranslatableField,
    TranslationValues
} from '@/types';
import { localizePath } from '@/types';
import { cn } from '../../../../lib/cn';
import { Stack } from '../../../../components/layout';
import { Badge } from '../../../../components/ui/Badge';
import { Button } from '../../../../components/ui/Button';
import { Card } from '../../../../components/ui/Card';
import { ConfirmDialog } from '../../../../components/ui/ConfirmDialog';
import { Field } from '../../../../components/ui/Field';
import { Input } from '../../../../components/ui/Input';
import { Switch } from '../../../../components/ui/Switch';
import { Textarea } from '../../../../components/ui/Textarea';
import { useModal } from '../../../../components/ui/ModalProvider';
import { useToast } from '../../../../components/ui/ToastProvider';
import { listLanguages, SuggestionSummary } from '../../../localization';
import { useTranslateAll } from '../../hooks/useTranslateAll';
import { useTranslationSuggestion } from '../../hooks/useTranslationSuggestion';
import { selectTranslateAllLanguages } from '../../lib/selectTranslateAllLanguages';
import {
    deleteTranslation,
    getTranslationOverview,
    restoreTranslation,
    saveTranslation
} from '../../api/client';
import styles from './ContentTranslations.module.scss';

/** The translation open in the editor. */
interface ITranslationDraft {
    /** Language being edited. */
    language: ILanguage;
    /** Each field's value as its input holds it; list entries are joined with commas. */
    values: Record<string, string>;
    /** Whether visitors are served the translation once it is saved. */
    published: boolean;
    /** Whether the translation is kept custom rather than in step with the English. */
    custom: boolean;
    /** The stored translation, or null when this save will create it. */
    existing: IContentTranslation | null;
}

/**
 * Turn stored values into what the inputs hold. A list becomes one line with
 * its entries separated by commas.
 *
 * @param fields - The type's translatable fields.
 * @param values - Values keyed by field name.
 * @returns One string per field.
 */
function toInputValues(fields: ReadonlyArray<ITranslatableField>, values: TranslationValues): Record<string, string> {
    const inputs: Record<string, string> = {};
    for (const field of fields) {
        const value = values[field.name];
        inputs[field.name] = Array.isArray(value) ? value.join(', ') : (value ?? '');
    }

    return inputs;
}

/**
 * Turn what the inputs hold back into values to save. A list is split on
 * commas, with blank entries dropped.
 *
 * @param fields - The type's translatable fields.
 * @param inputs - One string per field.
 * @returns Values keyed by field name.
 */
function fromInputValues(fields: ReadonlyArray<ITranslatableField>, inputs: Record<string, string>): TranslationValues {
    const values: TranslationValues = {};
    for (const field of fields) {
        const text = inputs[field.name] ?? '';
        values[field.name] = field.kind === 'string-list'
            ? text.split(',').map((entry) => entry.trim()).filter((entry) => entry !== '')
            : text;
    }

    return values;
}

/**
 * The values a new translation starts from: the English text, so the
 * translator has the same structure to replace, and an empty address field,
 * which means the English one is used.
 *
 * @param source - The English source.
 * @returns One input string per field.
 */
function startingValues(source: IContentTranslationSource): Record<string, string> {
    const inputs = toInputValues(source.fields, source.values);
    for (const field of source.fields) {
        if (field.kind === 'url') {
            inputs[field.name] = '';
        }
    }

    return inputs;
}

/**
 * Lists an item's translations by language and edits them.
 *
 * @param props - The item and the close handler.
 * @returns The language list, or the editor for one language.
 */
export function ContentTranslations({ typeId, contentId, title, publicPath, renderPreview, onClose }: IContentTranslationsProps) {
    const [languages, setLanguages] = useState<ILanguage[]>([]);
    const [translations, setTranslations] = useState<IContentTranslation[]>([]);
    const [proposals, setProposals] = useState<IContentTranslationProposal[]>([]);
    const [source, setSource] = useState<IContentTranslationSource | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [draft, setDraft] = useState<ITranslationDraft | null>(null);
    const [saving, setSaving] = useState(false);
    const [showPreview, setShowPreview] = useState(false);
    const [preview, setPreview] = useState('');
    const { push } = useToast();
    const { open, close } = useModal();
    const suggestion = useTranslationSuggestion(typeId, contentId, draft?.language.code ?? null);
    const suggesting = suggestion.running;
    // The open "Translate all" confirmation, if any. The modal provider sits
    // above the page and is not closed by navigation, so the editor closes the
    // dialog itself when it unmounts.
    const translateAllModalRef = useRef<string | null>(null);

    useEffect(
        /**
         * Close a "Translate all" confirmation still open when the editor
         * unmounts, so it is not left on screen for a page that has gone.
         *
         * @returns Cleanup that closes the open confirmation.
         */
        () => () => {
            if (translateAllModalRef.current) {
                close(translateAllModalRef.current);
            }
        },
        [close]
    );

    const markdownField = source?.fields.find((field) => field.kind === 'markdown') ?? null;

    /**
     * Load the configured languages, the item's translations, and the English
     * text they follow together, so the list never shows one without the
     * others.
     */
    const load = useCallback(async () => {
        try {
            const [languageList, overview] = await Promise.all([
                listLanguages(),
                getTranslationOverview(typeId, contentId)
            ]);
            setLanguages(languageList);
            setTranslations(overview.translations);
            // A server older than proposals sends no list.
            setProposals(overview.proposals ?? []);
            setSource(overview.source);
            setError(null);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to load translations');
        } finally {
            setLoading(false);
        }
    }, [typeId, contentId]);

    const translateAll = useTranslateAll(typeId, contentId, load);
    const translateAllTargets = selectTranslateAllLanguages(languages, translations);
    const translatingAll = translateAll.progress !== null;

    useEffect(
        /**
         * Load the list when the editor opens. It only appears after the
         * administrator asks for it, so this is a user-triggered load.
         */
        () => {
            void load();
        },
        [load]
    );

    useEffect(
        /**
         * Render a debounced preview of the Markdown field being edited,
         * through the renderer the content type supplied.
         *
         * @returns Cleanup that cancels a preview still waiting to run.
         */
        () => {
            let cleanup: (() => void) | undefined;
            if (showPreview && draft && markdownField && renderPreview) {
                const markdown = draft.values[markdownField.name] ?? '';
                /**
                 * Render the preview once typing has paused.
                 */
                const timeoutId = setTimeout(async () => {
                    try {
                        setPreview(await renderPreview(markdown));
                    } catch (err) {
                        setError(err instanceof Error ? err.message : 'Failed to generate preview');
                    }
                }, 500);
                cleanup = () => clearTimeout(timeoutId);
            }

            return cleanup;
        },
        [showPreview, draft, markdownField, renderPreview]
    );

    /**
     * Open the editor for a language, starting from the stored translation or
     * from the English text when there is none yet.
     *
     * @param language - The language to edit.
     * @param existing - The stored translation, or null to create one.
     */
    const openEditor = (language: ILanguage, existing: IContentTranslation | null) => {
        if (!source) {
            return;
        }
        setDraft({
            language,
            existing,
            values: existing ? toInputValues(source.fields, existing.values) : startingValues(source),
            published: existing?.published ?? false,
            custom: existing?.custom ?? false
        });
        setShowPreview(false);
        setPreview('');
        setError(null);
    };

    /** Change one field of the draft. */
    const changeValue = (name: string, value: string) => {
        setDraft((current) => (current ? { ...current, values: { ...current.values, [name]: value } } : current));
    };

    /**
     * Put a proposal's text in the editor, so the admin can correct it and
     * save their own version rather than approving it unchanged in the
     * curation queue. A custom setting the proposal asked for is carried over
     * too, so the switch shows what the proposer intended. Saving closes the
     * proposal's review either way.
     *
     * @param proposal - The proposal to start from.
     */
    const applyProposalText = (proposal: IContentTranslationProposal) => {
        if (source) {
            setDraft((current) => (current
                ? { ...current, values: toInputValues(source.fields, proposal.values), custom: proposal.custom ?? current.custom }
                : current));
        }
    };

    /**
     * Put a finished suggestion's text in the editor and show what the model
     * said and what it cost. The toast stays open when the model left notes,
     * because those are meant to be read before saving.
     *
     * @param result - The suggestion for the language open in the editor.
     */
    const applySuggestion = (result: IContentTranslationSuggestion) => {
        if (!source) {
            return;
        }
        setDraft((current) => (current ? { ...current, values: toInputValues(source.fields, result.values) } : current));
        suggestion.clearAvailable();
        push({
            tone: 'success',
            title: 'Suggested a translation — review, then save',
            description: (
                <SuggestionSummary
                    notes={result.notes}
                    costUsd={result.costUsd}
                    model={result.model}
                    usage={result.usage}
                />
            ),
            duration: result.notes !== null ? 0 : undefined
        });
    };

    /**
     * Ask the AI model to translate the item into the draft's language and
     * put its values in the fields.
     *
     * Nothing is saved: the administrator reviews the text and saves it as
     * usual. Text already typed would be lost, so the administrator confirms
     * before it is replaced.
     */
    const suggestDraft = async () => {
        if (!draft || !source) {
            return;
        }
        const starting = draft.existing ? toInputValues(source.fields, draft.existing.values) : startingValues(source);
        const edited = source.fields.some((field) => draft.values[field.name] !== starting[field.name]);
        if (edited && !confirm('Replace the text in the editor with an AI suggestion?')) {
            return;
        }
        try {
            const result = await suggestion.request();
            // Null means the editor closed or changed language. The result
            // stays on the server and is offered when the language is reopened.
            if (result) {
                applySuggestion(result);
            }
        } catch (err) {
            push({ tone: 'danger', title: 'Could not suggest a translation', description: err instanceof Error ? err.message : String(err) });
        }
    };

    /**
     * Save the draft. It is live as soon as it is saved, if it is published.
     */
    const saveDraft = async () => {
        if (!draft || !source) {
            return;
        }
        setSaving(true);
        setError(null);
        try {
            await saveTranslation(typeId, contentId, draft.language.code, {
                values: fromInputValues(source.fields, draft.values),
                published: draft.published,
                custom: draft.custom
            });
            setDraft(null);
            await load();
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to save translation');
        } finally {
            setSaving(false);
        }
    };

    /**
     * Soft-delete or restore a translation, then reload the list.
     *
     * @param language - The translation's language code.
     * @param action - Which change to make.
     */
    const changeDeletion = async (language: string, action: 'delete' | 'restore') => {
        if (action === 'delete' && !confirm('Delete this translation? It stops being served in this language. You can restore it later.')) {
            return;
        }
        try {
            if (action === 'delete') {
                await deleteTranslation(typeId, contentId, language);
            } else {
                await restoreTranslation(typeId, contentId, language);
            }
            await load();
        } catch (err) {
            setError(err instanceof Error ? err.message : `Failed to ${action} translation`);
        }
    };

    /**
     * Ask the administrator to confirm "Translate all", then start it. The
     * dialog names every language the run will publish and says what it costs
     * and replaces, because nothing it saves goes through review.
     */
    const confirmTranslateAll = () => {
        const targets = translateAllTargets;
        const replacedProposals = proposals.filter((proposal) => targets.some((language) => language.code === proposal.language)).length;
        const count = targets.length === 1 ? '1 language' : `${targets.length} languages`;
        const modalId = open({
            title: 'Translate and publish all',
            content: (
                <ConfirmDialog
                    label={title}
                    confirmLabel="Translate and publish"
                    message={(
                        <>
                            Translate <strong>{title}</strong> into {count} ({targets.map((language) => language.name).join(', ')})
                            and publish each translation as soon as it is saved, without review. Each language is one
                            paid AI request, and they run one at a time.
                            {replacedProposals > 0 && ` Saving closes ${replacedProposals === 1 ? '1 proposal' : `${replacedProposals} proposals`} waiting in the curation queue.`}
                            {' '}Up-to-date, custom, and deleted translations, and languages that are not enabled, are
                            skipped. Leaving this page stops the run after the language in progress.
                        </>
                    )}
                    onConfirm={() => {
                        translateAllModalRef.current = null;
                        close(modalId);
                        void translateAll.start(targets);
                    }}
                    onCancel={() => {
                        translateAllModalRef.current = null;
                        close(modalId);
                    }}
                />
            )
        });
        translateAllModalRef.current = modalId;
    };

    /**
     * Render the input for one field, chosen by its kind.
     *
     * @param field - The field.
     * @param value - The draft's text for it.
     * @param language - The draft's language, named in the accessible label.
     * @returns The control.
     */
    const renderControl = (field: ITranslatableField, value: string, language: ILanguage) => {
        const id = `translation-${field.name}`;
        const label = `${field.label} (${language.name})`;
        let control: ReactNode;
        if (field.kind === 'markdown' || field.kind === 'multiline') {
            control = (
                <Textarea
                    id={id}
                    className={field.kind === 'markdown' ? styles.markdown : undefined}
                    rows={field.kind === 'markdown' ? undefined : 3}
                    value={value}
                    onChange={(event) => changeValue(field.name, event.target.value)}
                    aria-label={label}
                    spellCheck={false}
                />
            );
        } else {
            control = (
                <Input
                    id={id}
                    value={value}
                    onChange={(event) => changeValue(field.name, event.target.value)}
                    aria-label={label}
                />
            );
        }

        return control;
    };

    /**
     * Render the English side of one field, or the preview in place of the
     * Markdown field's English text when the preview is on.
     *
     * @param field - The field.
     * @returns The read-only English value.
     */
    const renderEnglish = (field: ITranslatableField) => {
        const value = toInputValues([field], source?.values ?? {})[field.name];
        let english: ReactNode;
        if (showPreview && field.kind === 'markdown') {
            english = <div className={styles.preview} dangerouslySetInnerHTML={{ __html: preview }} />;
        } else if (field.kind === 'markdown' || field.kind === 'multiline') {
            english = (
                <Textarea
                    className={field.kind === 'markdown' ? styles.markdown : undefined}
                    rows={field.kind === 'markdown' ? undefined : 3}
                    value={value}
                    readOnly
                    aria-label={`English ${field.label.toLowerCase()}`}
                    spellCheck={false}
                />
            );
        } else {
            english = <Input value={value} readOnly aria-label={`English ${field.label.toLowerCase()}`} />;
        }

        return english;
    };

    const errorCard = error && (
        <Card tone="muted" padding="md">
            <p className={styles.error}>{error}</p>
        </Card>
    );

    if (draft && source) {
        const translatedPath = publicPath ? localizePath(publicPath, draft.language.code) : null;
        const draftProposal = proposals.find((candidate) => candidate.language === draft.language.code) ?? null;
        const availableSuggestion = suggestion.available;
        return (
            <div className={styles.container}>
                <Card padding="md">
                    <div className={styles.header}>
                        <h2 className={styles.title}>
                            {draft.existing ? 'Edit' : 'Translate'}: {title} → {draft.language.name}
                        </h2>
                        <div className={styles.actions}>
                            <span className={styles.switch_label}>
                                <Switch
                                    on={draft.published}
                                    onChange={(next) => setDraft((current) => (current ? { ...current, published: next } : current))}
                                    aria-label="Published"
                                />
                                Published
                            </span>
                            <span
                                className={styles.switch_label}
                                title="A custom version is written for its own readers and no longer tracks the English, so it is never flagged stale."
                            >
                                <Switch
                                    on={draft.custom}
                                    onChange={(next) => setDraft((current) => (current ? { ...current, custom: next } : current))}
                                    aria-label="Custom version, does not track the English"
                                />
                                Custom
                            </span>
                            <Button
                                variant="ghost"
                                icon={<Sparkles size={18} />}
                                onClick={() => void suggestDraft()}
                                loading={suggesting}
                                disabled={saving}
                            >
                                Suggest
                            </Button>
                            {markdownField && renderPreview && (
                                <Button
                                    variant="ghost"
                                    icon={<Eye size={18} />}
                                    onClick={() => setShowPreview(!showPreview)}
                                >
                                    {showPreview ? 'Show English' : 'Show Preview'}
                                </Button>
                            )}
                            <Button
                                variant="secondary"
                                icon={<X size={18} />}
                                onClick={() => setDraft(null)}
                                disabled={saving}
                            >
                                Cancel
                            </Button>
                            <Button
                                variant="primary"
                                icon={<Save size={18} />}
                                onClick={() => void saveDraft()}
                                loading={saving}
                                disabled={suggesting}
                            >
                                Save
                            </Button>
                        </div>
                    </div>
                    {translatedPath && (
                        <p className={styles.row_meta}>
                            Served at <code>{translatedPath}</code> while published and the language is enabled.
                        </p>
                    )}
                </Card>

                {errorCard}

                {suggesting && (
                    <Card tone="muted" padding="sm">
                        <p className={styles.notice_quiet} role="status">
                            Translating into {draft.language.name}. A long item can take a few minutes. You can leave
                            this page: the suggestion is kept and offered here when you come back.
                        </p>
                    </Card>
                )}

                {availableSuggestion && (
                    <Card tone="muted" padding="sm">
                        <div className={styles.proposal_notice}>
                            <p className={styles.notice_quiet} role="status">
                                An AI suggestion for {draft.language.name} has finished and has not been saved. Using
                                it replaces the text in the editor.
                            </p>
                            <Button
                                variant="secondary"
                                size="sm"
                                icon={<Sparkles size={16} />}
                                onClick={() => applySuggestion(availableSuggestion)}
                                disabled={saving}
                            >
                                Use suggestion
                            </Button>
                        </div>
                    </Card>
                )}

                {draft.existing?.stale && !draft.custom && (
                    <Card tone="muted" padding="sm">
                        <p className={styles.notice}>
                            The English text has changed since this translation was saved. Saving records the
                            translation as matching the current English text.
                        </p>
                    </Card>
                )}

                {draft.custom && (
                    <Card tone="muted" padding="sm">
                        <p className={styles.notice_quiet}>
                            Custom version: written for {draft.language.name} readers rather than kept in step with
                            the English, so it is never flagged stale.
                            {draft.existing?.englishChanged && ' The English has changed since this version was last saved; check whether any fact here needs the same change.'}
                        </p>
                    </Card>
                )}

                {draftProposal && (
                    <Card tone="muted" padding="sm">
                        <div className={styles.proposal_notice}>
                            <p className={styles.notice}>
                                A proposed {draft.language.name} translation is waiting for review in
                                the <a href="/system/curation">curation queue</a>
                                {draftProposal.source ? ` (from ${draftProposal.source})` : ''}. Saving here replaces it
                                and closes its review.
                                {draftProposal.stale && ' The English has changed since it was proposed, so it can no longer be approved as it is.'}
                            </p>
                            <Button
                                variant="secondary"
                                size="sm"
                                icon={<Inbox size={16} />}
                                onClick={() => applyProposalText(draftProposal)}
                                disabled={saving || suggesting}
                            >
                                Use proposed text
                            </Button>
                        </div>
                    </Card>
                )}

                {source.pendingEdit && (
                    <Card tone="muted" padding="sm">
                        <p className={styles.notice}>
                            An English edit is awaiting review. Translate the English text shown here; once the
                            edit is approved, this translation will be marked stale so you can update it.
                        </p>
                    </Card>
                )}

                <Card padding="md">
                    <Stack gap="md">
                        {source.fields.map((field) => (
                            <div
                                key={field.name}
                                // A Markdown field needs the full width sooner
                                // than a one-line field does, so it stacks at
                                // a wider breakpoint. See the module's rules.
                                className={cn(styles.field_row, field.kind === 'markdown' && styles['field_row--wide'])}
                            >
                                <div className={styles.field_side}>
                                    <span className={styles.side_label}>
                                        {showPreview && field.kind === 'markdown' ? 'Preview' : 'English'}
                                    </span>
                                    {renderEnglish(field)}
                                </div>
                                <div className={styles.field_side}>
                                    <Field
                                        label={`${field.label}${field.required ? '' : ' (optional)'}`}
                                        htmlFor={`translation-${field.name}`}
                                        hint={field.kind === 'string-list'
                                            ? 'Separate entries with commas.'
                                            : field.hint}
                                    >
                                        {renderControl(field, draft.values[field.name] ?? '', draft.language)}
                                    </Field>
                                </div>
                            </div>
                        ))}
                    </Stack>
                </Card>
            </div>
        );
    }

    return (
        <div className={styles.container}>
            <Card padding="md">
                <Stack gap="sm">
                    <div className={styles.header}>
                        <h2 className={styles.title}>Translations: {title}</h2>
                        <div className={styles.actions}>
                            {translatingAll && (
                                <Button
                                    variant="secondary"
                                    icon={<Square size={18} />}
                                    onClick={translateAll.stop}
                                    disabled={translateAll.stopping}
                                >
                                    {translateAll.stopping ? 'Stopping…' : 'Stop'}
                                </Button>
                            )}
                            <Button
                                variant="primary"
                                icon={<Languages size={18} />}
                                onClick={confirmTranslateAll}
                                loading={translatingAll}
                                disabled={loading || translateAllTargets.length === 0}
                                title={translateAllTargets.length === 0 && !loading
                                    ? 'Every enabled language is up to date, custom, or deleted.'
                                    : undefined}
                            >
                                Translate all ({translateAllTargets.length})
                            </Button>
                            <Button variant="secondary" icon={<ArrowLeft size={18} />} onClick={onClose}>
                                Back
                            </Button>
                        </div>
                    </div>
                    {translateAll.progress && (
                        <p className={styles.row_meta} role="status">
                            Translating {translateAll.progress.language.name} ({translateAll.progress.position} of {translateAll.progress.total}).
                            Each language can take a few minutes.
                            {translateAll.stopping && ' The run stops once this language is saved.'}
                        </p>
                    )}
                </Stack>
            </Card>

            {errorCard}

            <Card padding="md">
                {loading ? (
                    <p className="text-muted">Loading translations...</p>
                ) : languages.length === 0 ? (
                    <p className="text-muted">
                        No languages are configured. Add one in System → Localization before translating.
                    </p>
                ) : (
                    <ul className={styles.list}>
                        {languages.map((language) => {
                            const translation = translations.find((candidate) => candidate.language === language.code) ?? null;
                            const proposal = proposals.find((candidate) => candidate.language === language.code) ?? null;
                            const translatedPath = publicPath ? localizePath(publicPath, language.code) : null;
                            return (
                                <li key={language.code} className={styles.row}>
                                    <Stack gap="sm">
                                        <div className={styles.row_header}>
                                            <span className={styles.language_name}>
                                                {language.name} <span className="text-muted">({language.nativeName})</span>
                                            </span>
                                            {!translation && <Badge tone="neutral">Not translated</Badge>}
                                            {translation && !translation.deletedAt && (
                                                <Badge tone={translation.published ? 'success' : 'neutral'}>
                                                    {translation.published ? 'Published' : 'Draft'}
                                                </Badge>
                                            )}
                                            {translation?.custom && !translation.deletedAt && (
                                                <Badge tone="success"><Check size={12} aria-hidden="true" /> Custom</Badge>
                                            )}
                                            {translation?.stale && !translation.deletedAt && (
                                                <Badge tone="warning"><AlertCircle size={12} /> English changed</Badge>
                                            )}
                                            {translation?.deletedAt && (
                                                <Badge tone="neutral"><Archive size={12} /> Deleted</Badge>
                                            )}
                                            {proposal && (
                                                <Badge tone="info"><Inbox size={12} /> Proposal waiting</Badge>
                                            )}
                                            {!language.enabled && <Badge tone="neutral">Language disabled</Badge>}
                                        </div>
                                        <p className={styles.row_meta}>
                                            {translation && translatedPath
                                                ? `Served at ${translatedPath} while published${language.enabled ? '' : ' and the language is enabled'}.`
                                                : translation
                                                    ? 'Served in this language while published.'
                                                    : 'Not served in this language.'}
                                        </p>
                                        {translation?.custom && translation.englishChanged && !translation.deletedAt && (
                                            <p className={styles.row_meta}>
                                                Custom version. The English has changed since it was last saved.
                                            </p>
                                        )}
                                        {proposal && (
                                            <p className={styles.row_meta}>
                                                A proposed translation is waiting in the <a href="/system/curation">curation queue</a>.
                                                {translation ? ' Approving it replaces the saved text.' : ' Approving it saves a draft you then publish here.'}
                                                {proposal.custom === true && !translation?.custom && ' It also asks to mark this version custom.'}
                                                {proposal.custom === false && translation?.custom && ' It also asks to return this version to tracking the English.'}
                                            </p>
                                        )}
                                    </Stack>
                                    <div className={styles.actions}>
                                        {!translation && (
                                            <Button
                                                variant="ghost"
                                                size="sm"
                                                icon={<Plus size={16} />}
                                                onClick={() => openEditor(language, null)}
                                                disabled={translatingAll}
                                            >
                                                Translate
                                            </Button>
                                        )}
                                        {translation && !translation.deletedAt && (
                                            <>
                                                <Button
                                                    variant="ghost"
                                                    size="sm"
                                                    icon={<Edit size={16} />}
                                                    onClick={() => openEditor(language, translation)}
                                                    disabled={translatingAll}
                                                >
                                                    Edit
                                                </Button>
                                                <Button
                                                    variant="ghost"
                                                    size="sm"
                                                    icon={<Trash2 size={16} />}
                                                    onClick={() => void changeDeletion(language.code, 'delete')}
                                                    disabled={translatingAll}
                                                >
                                                    Delete
                                                </Button>
                                            </>
                                        )}
                                        {translation?.deletedAt && (
                                            <Button
                                                variant="ghost"
                                                size="sm"
                                                icon={<RotateCcw size={16} />}
                                                onClick={() => void changeDeletion(language.code, 'restore')}
                                                disabled={translatingAll}
                                            >
                                                Restore
                                            </Button>
                                        )}
                                    </div>
                                </li>
                            );
                        })}
                    </ul>
                )}
            </Card>
        </div>
    );
}
