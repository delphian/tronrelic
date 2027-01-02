/**
 * @file IContentTranslationSuggestionJob.ts
 *
 * One AI translation suggestion running in the background. A long item takes
 * the model minutes, which is longer than the proxy in front of the site keeps
 * a silent request open, so the Suggest route starts a job and returns at
 * once. The browser then reads the job until it finishes. The backend writes
 * this shape and the translation editor reads it, so both share it here.
 */

import type { IContentTranslationSuggestion } from './IContentTranslationSuggestion.js';

/**
 * The state of the latest suggestion for one item and language.
 */
export interface IContentTranslationSuggestionJob {
    /** Identifies this run, so a reader notices when a newer run replaced it. */
    id: string;

    /** Managed content type of the item. */
    typeId: string;

    /** Core content id of the item. */
    contentId: string;

    /** Language code being translated into. */
    language: string;

    /** `running` until the model answers, then `done` or `failed`. */
    status: 'running' | 'done' | 'failed';

    /** The finished suggestion, or null unless the status is `done`. */
    suggestion: IContentTranslationSuggestion | null;

    /** Why the run failed, written for the administrator, or null. */
    error: string | null;

    /**
     * True when the English changed after a finished run started. Saving such
     * a suggestion would record it as matching text it was not made from.
     */
    sourceChanged: boolean;

    /** When the run started, as an ISO 8601 timestamp. */
    startedAt: string;

    /** When the run finished, as an ISO 8601 timestamp, or null while it runs. */
    finishedAt: string | null;
}
