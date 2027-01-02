'use client';

/**
 * @fileoverview Runs "Translate all" for one content item: for each chosen
 * language in turn, ask the AI model for a translation, save it published, and
 * report the result in a toast.
 *
 * Doing this by hand means opening each language, switching Published on,
 * pressing Suggest, and saving. The hook does the same steps through the same
 * admin endpoints, so the backend sees nothing it would not see from the
 * editor.
 *
 * - One language runs at a time. Each suggestion is a paid model call that can
 *   take minutes, and checking on several at once would use up the admin
 *   routes' shared request allowance. Running them in turn also lets the
 *   toasts arrive in list order.
 * - The run lives in the browser. Stopping, or leaving the editor, ends it
 *   after the language in progress has been saved.
 * - Eligibility is checked again before each language, because the list was
 *   chosen at confirmation and a long run outlives that reading. A language
 *   translated, marked custom, or deleted meanwhile is skipped.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ILanguage } from '@/types';
import { useToast } from '../../../components/ui/ToastProvider';
import { listLanguages, SuggestionSummary } from '../../localization';
import { getTranslationOverview, saveTranslation, startTranslationSuggestion } from '../api/client';
import { followSuggestionJob } from '../lib/followSuggestionJob';
import { selectTranslateAllLanguages } from '../lib/selectTranslateAllLanguages';

/** Where a running "Translate all" has got to, for the editor to show. */
export interface ITranslateAllProgress {
    /** The language being translated now. */
    language: ILanguage;
    /** Its place in the run, counting from 1. */
    position: number;
    /** How many languages the run covers. */
    total: number;
}

/** What the editor needs to start, show, and stop a run. */
export interface IUseTranslateAll {
    /** The run's progress, or null when no run is going. */
    progress: ITranslateAllProgress | null;
    /** True once Stop was pressed, until the language in progress finishes. */
    stopping: boolean;
    /** Start a run over the given languages. */
    start: (targets: ReadonlyArray<ILanguage>) => Promise<void>;
    /** Ask the run to end after the language in progress. */
    stop: () => void;
}

/**
 * Translate, publish, and report each chosen language of one item in turn.
 *
 * @param typeId - The managed content type, which picks the admin route.
 * @param contentId - Core content id of the item being translated.
 * @param onSaved - Called after each save so the editor reloads its list and
 * the language's badge changes while the run continues.
 * @returns The run's progress and the controls to start and stop it.
 */
export function useTranslateAll(typeId: string, contentId: string, onSaved: () => Promise<void>): IUseTranslateAll {
    const [progress, setProgress] = useState<ITranslateAllProgress | null>(null);
    const [stopping, setStopping] = useState(false);
    const { push } = useToast();
    // Read between languages. A ref rather than state, because the loop runs
    // in one closure and would never see a state change made after it began.
    const stopRef = useRef(false);
    // False once the editor has closed. The confirmation dialog is held by the
    // app-level modal provider, which has no route listener and outlives this
    // editor, so a confirmation pressed after the administrator navigated away
    // must not reset the stop flag and start a paid run for the item they left.
    const mountedRef = useRef(true);

    useEffect(
        /**
         * End a run when the editor closes, so it does not keep spending paid
         * requests for a page the administrator has left.
         *
         * @returns Cleanup that asks the run to stop and refuses a later start.
         */
        () => {
            mountedRef.current = true;
            return () => {
                stopRef.current = true;
                mountedRef.current = false;
            };
        },
        []
    );

    /**
     * Work through the languages one at a time. A failure is reported and the
     * run moves on, so one bad reply does not block the other languages. A
     * start asked for after the editor closed does nothing, because it can
     * only come from a confirmation the administrator has already navigated
     * away from.
     *
     * @param targets - The languages to translate, in the order to run them.
     */
    const start = useCallback(async (targets: ReadonlyArray<ILanguage>) => {
        if (!mountedRef.current) {
            return;
        }
        stopRef.current = false;
        setStopping(false);
        let saved = 0;
        let failed = 0;
        let skipped = 0;
        for (let index = 0; index < targets.length && !stopRef.current; index++) {
            const language = targets[index];
            setProgress({ language, position: index + 1, total: targets.length });
            try {
                // `targets` was chosen when the administrator confirmed, and a
                // run of several languages lasts long enough for someone else
                // to translate, mark custom, or delete a language still queued.
                // Ask again against the stored state with the rule the button
                // uses, so the run neither pays for a request it no longer
                // needs nor replaces text saved since it started.
                const [languageList, overview] = await Promise.all([
                    listLanguages(),
                    getTranslationOverview(typeId, contentId)
                ]);
                const eligible = selectTranslateAllLanguages(languageList, overview.translations).some(
                    /**
                     * Match the queued language against the fresh selection.
                     *
                     * @param candidate - A language the rule still picks.
                     * @returns True when it is the language about to run.
                     */
                    (candidate) => candidate.code === language.code
                );
                if (!eligible) {
                    skipped += 1;
                    push({
                        tone: 'warning',
                        title: `Skipped ${language.name}`,
                        description: 'Its translation was saved, marked custom, or deleted since the run started, so the run left it alone.'
                    });
                    continue;
                }
                // Reuse a suggestion an earlier run paid for but never saved,
                // for example because the tab was closed while it ran. Nothing
                // aborts the wait, so a run that is stopped still saves the
                // language in progress.
                const job = await startTranslationSuggestion(typeId, contentId, language.code, true);
                const result = await followSuggestionJob(job);
                if (!result) {
                    throw new Error('The translation finished without any text. Try again.');
                }
                // The check above cannot cover the suggestion itself, which
                // takes minutes. `custom` is left out so that a curator who
                // marks the translation custom inside that window keeps the
                // setting, even though this save still replaces the text.
                await saveTranslation(typeId, contentId, language.code, {
                    values: result.values,
                    published: true
                });
                saved += 1;
                push({
                    tone: 'success',
                    title: `Translated and published: ${language.name}`,
                    description: (
                        <SuggestionSummary
                            notes={result.notes}
                            costUsd={result.costUsd}
                            model={result.model}
                            usage={result.usage}
                        />
                    ),
                    // Notes are the model's warnings about its own text, which
                    // is already live, so they stay until the admin closes them.
                    duration: result.notes !== null ? 0 : undefined
                });
                await onSaved();
            } catch (err) {
                failed += 1;
                push({
                    tone: 'danger',
                    title: `Could not translate ${language.name}`,
                    description: err instanceof Error ? err.message : String(err)
                });
            }
        }
        const notStarted = targets.length - saved - failed - skipped;
        push({
            tone: failed > 0 ? 'warning' : 'success',
            title: notStarted > 0 ? 'Translate all stopped' : 'Translate all finished',
            description: `${saved} published, ${failed} failed${skipped > 0 ? `, ${skipped} skipped` : ''}${notStarted > 0 ? `, ${notStarted} not started` : ''}.`
        });
        setProgress(null);
        setStopping(false);
    }, [typeId, contentId, onSaved, push]);

    /**
     * Ask the run to end. The request already sent cannot be taken back, so
     * its translation is still saved before the run ends.
     */
    const stop = useCallback(() => {
        stopRef.current = true;
        setStopping(true);
    }, []);

    return { progress, stopping, start, stop };
}
