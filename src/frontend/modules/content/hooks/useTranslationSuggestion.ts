'use client';

/**
 * @fileoverview Connects the translation editor to the background AI
 * suggestion for the language it has open.
 *
 * A suggestion keeps running on the server after the editor closes, and its
 * result is kept. So when a language is opened, the hook looks for a job
 * already there: one still running is followed, and a finished one is offered.
 * It is offered rather than applied because the administrator may have typed
 * text since, and only a press of Suggest agrees to replace that.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { IContentTranslationSuggestion } from '@/types';
import { getTranslationSuggestion, startTranslationSuggestion } from '../api/client';
import { followSuggestionJob } from '../lib/followSuggestionJob';

/** What the editor needs to request, show, and offer a suggestion. */
export interface IUseTranslationSuggestion {
    /** True while a suggestion for the open language is running. */
    running: boolean;
    /** A finished suggestion found on the server and not used yet, or null. */
    available: IContentTranslationSuggestion | null;
    /**
     * Request a new suggestion and wait for it. Resolves to null when the
     * editor closed or changed language first, and rejects when it failed.
     */
    request: () => Promise<IContentTranslationSuggestion | null>;
    /** Stop offering the available suggestion, once its text is in the editor. */
    clearAvailable: () => void;
}

/**
 * Follow the AI suggestion of one item in the language being edited.
 *
 * @param typeId - The managed content type, which picks the admin route.
 * @param contentId - Core content id of the item being translated.
 * @param language - Code of the language open in the editor, or null when none
 *   is, which stops all checking.
 * @returns The suggestion's state and the controls for it.
 */
export function useTranslationSuggestion(
    typeId: string,
    contentId: string,
    language: string | null
): IUseTranslationSuggestion {
    const [running, setRunning] = useState(false);
    const [available, setAvailable] = useState<IContentTranslationSuggestion | null>(null);
    // The one wait in progress. Aborted when the language changes, so text for
    // one language can never land in another's editor.
    const waitRef = useRef<AbortController | null>(null);

    useEffect(
        /**
         * Look for a job left from an earlier visit when a language is opened.
         *
         * @returns Cleanup that stops following and clears what was shown.
         */
        () => {
            const wait = new AbortController();
            waitRef.current = wait;

            /**
             * Follow or offer the job found. A failure is not reported: the
             * administrator did not ask for anything here, and Suggest still
             * works.
             *
             * @param code - The language just opened.
             */
            const resume = async (code: string) => {
                try {
                    const job = await getTranslationSuggestion(typeId, contentId, code);
                    if (job && !wait.signal.aborted) {
                        setRunning(job.status === 'running');
                        const suggestion = await followSuggestionJob(job, wait.signal);
                        if (!wait.signal.aborted) {
                            setAvailable(suggestion);
                        }
                    }
                } catch {
                    // Nothing to offer; see above.
                } finally {
                    if (!wait.signal.aborted) {
                        setRunning(false);
                    }
                }
            };

            if (language !== null) {
                void resume(language);
            }

            return () => {
                waitRef.current?.abort();
                setRunning(false);
                setAvailable(null);
            };
        },
        [typeId, contentId, language]
    );

    /**
     * Start a suggestion and wait for it, taking over from any wait the
     * opening lookup began so the result is not also offered.
     *
     * @returns The suggestion, or null when the editor moved on first.
     */
    const request = useCallback(async () => {
        let suggestion: IContentTranslationSuggestion | null = null;
        if (language !== null) {
            waitRef.current?.abort();
            const wait = new AbortController();
            waitRef.current = wait;
            setRunning(true);
            setAvailable(null);
            try {
                const job = await startTranslationSuggestion(typeId, contentId, language, false);
                suggestion = await followSuggestionJob(job, wait.signal);
            } catch (error) {
                // Once the editor has moved on, nobody is waiting for the error.
                if (!wait.signal.aborted) {
                    throw error;
                }
            } finally {
                if (!wait.signal.aborted) {
                    setRunning(false);
                }
            }
        }

        return suggestion;
    }, [typeId, contentId, language]);

    /** Withdraw the offer. */
    const clearAvailable = useCallback(() => setAvailable(null), []);

    return { running, available, request, clearAvailable };
}
