/**
 * @fileoverview Waits for a background AI translation to finish by asking the
 * server about it every few seconds.
 *
 * - Every admin content route shares one allowance of 60 requests a minute per
 *   IP address. One check every five seconds uses 12 of them, which leaves
 *   room for the editor's own requests and for a second tab.
 * - A check can fail while the job itself is fine: the allowance ran out, the
 *   network dropped, or the backend is restarting. Failed checks are retried
 *   for about two minutes before giving up, because giving up early hides a
 *   translation that has been paid for.
 */

import type { IContentTranslationSuggestion, IContentTranslationSuggestionJob } from '@/types';
import { getTranslationSuggestion } from '../api/client';

/** Time between checks. */
const POLL_INTERVAL_MS = 5_000;

/** Failed checks in a row, about two minutes' worth, before giving up. */
const MAX_FAILED_CHECKS = 24;

/**
 * Wait, ending early when the caller stops being interested.
 *
 * @param ms - How long to wait.
 * @param signal - Ends the wait when aborted.
 * @returns Resolves after the wait or the abort.
 */
function pause(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
        /** Finish the wait and drop the listener, so a long run does not pile them up. */
        const finish = () => {
            clearTimeout(timer);
            signal?.removeEventListener('abort', finish);
            resolve();
        };
        const timer = setTimeout(finish, ms);
        signal?.addEventListener('abort', finish);
    });
}

/**
 * Follow a job until it finishes.
 *
 * @param job - The job as it was last read.
 * @param signal - Stops following when aborted. The job itself carries on, and
 *   its result stays on the server.
 * @returns The finished suggestion, or null when following was aborted.
 * @throws Error when the job failed, was replaced by a newer one, no longer
 *   matches the English, or could not be checked for about two minutes.
 */
export async function followSuggestionJob(
    job: IContentTranslationSuggestionJob,
    signal?: AbortSignal
): Promise<IContentTranslationSuggestion | null> {
    let current = job;
    let failedChecks = 0;
    while (current.status === 'running' && !signal?.aborted) {
        await pause(POLL_INTERVAL_MS, signal);
        if (!signal?.aborted) {
            let latest: IContentTranslationSuggestionJob | null = current;
            try {
                latest = await getTranslationSuggestion(job.typeId, job.contentId, job.language);
                failedChecks = 0;
            } catch (error) {
                failedChecks += 1;
                if (failedChecks >= MAX_FAILED_CHECKS) {
                    throw error;
                }
            }
            if (latest?.id !== job.id) {
                throw new Error('Another request replaced this translation. Try again.');
            }
            current = latest;
        }
    }

    let suggestion: IContentTranslationSuggestion | null = null;
    if (!signal?.aborted) {
        if (current.status === 'failed' || !current.suggestion) {
            throw new Error(current.error ?? 'The translation failed without a reason. Try again.');
        }
        if (current.sourceChanged) {
            throw new Error('The English changed while the translation was running. Try again.');
        }
        suggestion = current.suggestion;
    }

    return suggestion;
}
