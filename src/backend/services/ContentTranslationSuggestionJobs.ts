/**
 * @fileoverview Runs AI translation suggestions in the background and keeps
 * each result until it is used.
 *
 * Translating a long page takes the model minutes. Cloudflare closes a request
 * that stays silent for about two, so a suggestion must never be answered on
 * the request that asked for it: the model would finish, the run would be paid
 * for, and the text would have nowhere to go.
 *
 * - There is at most one job per item and language. Asking again while one
 *   runs joins it, so two presses never pay for two runs.
 * - A finished result stays until a translation is saved over it, a newer run
 *   replaces it, or `RETENTION_SECONDS` passes.
 * - Jobs run inside this process, so a restart ends them. `initialize` marks
 *   those failed, and a job older than any run can last is read as failed.
 *
 * @module backend/services/ContentTranslationSuggestionJobs
 */

import { createHash, randomUUID } from 'node:crypto';
import type { Collection } from 'mongodb';
import type {
    IContentActor,
    IContentTranslationService,
    IContentTranslationSuggestion,
    IContentTranslationSuggestionJob,
    IDatabaseService,
    ISystemLogService,
    TranslationValues
} from '@/types';
import { DEFAULT_LANGUAGE, LANGUAGE_CODE_PATTERN } from '@/types';
import { ContentTranslationInputError } from './content-translation-errors.js';

/** Core-owned collection holding the latest suggestion job per item and language. */
export const CONTENT_TRANSLATION_SUGGESTION_JOBS_COLLECTION = 'content_translation_suggestion_jobs';

/** How long a job is kept, so an unused suggestion can still be picked up days later. */
const RETENTION_SECONDS = 7 * 24 * 60 * 60;

/**
 * Age at which a job still marked running is treated as dead. It must stay
 * above the ten minutes an AI request may take, or a live run would be
 * reported as failed.
 */
const MAX_RUN_MS = 12 * 60 * 1000;

/** Shown for a job whose process ended before the model answered. */
const INTERRUPTED_MESSAGE = 'The server restarted before the translation finished. Try again.';

/** MongoDB's error code for a write that breaks a unique index. */
const DUPLICATE_KEY_CODE = 11000;

/** One stored job. */
interface ISuggestionJobDocument {
    /** Identifies the run; replaced when a new run takes over the document. */
    jobId: string;
    /** Managed content type of the item. */
    typeId: string;
    /** Core content id of the item. */
    contentId: string;
    /** Language code being translated into. */
    language: string;
    /** Where the run has got to. */
    status: IContentTranslationSuggestionJob['status'];
    /** Fingerprint of the English the run started from. */
    sourceHash: string;
    /** The result, once done. */
    suggestion: IContentTranslationSuggestion | null;
    /** Why the run failed. */
    error: string | null;
    /** When the run started; the retention index counts from here. */
    startedAt: Date;
    /** When the run finished. */
    finishedAt: Date | null;
}

/** The translation service methods a job needs. */
type SuggestionSource = Pick<IContentTranslationService, 'getOverview' | 'suggestTranslation'>;

/**
 * Starts, reports, and discards background translation suggestions.
 */
export class ContentTranslationSuggestionJobs {
    private readonly collection: Collection<ISuggestionJobDocument>;

    /**
     * @param database - Core database holding the jobs collection.
     * @param translations - Runs the suggestion and reads the English it follows.
     * @param logger - Scoped logger; each run is recorded with how long it took.
     */
    constructor(
        private readonly database: IDatabaseService,
        private readonly translations: SuggestionSource,
        private readonly logger: ISystemLogService
    ) {
        this.collection = database.getCollection<ISuggestionJobDocument>(CONTENT_TRANSLATION_SUGGESTION_JOBS_COLLECTION);
    }

    /**
     * Create the indexes and close jobs a previous process left running. Call
     * once at startup, before any job can start.
     *
     * @returns Resolves when the collection is ready.
     */
    async initialize(): Promise<void> {
        await this.database.createIndex(
            CONTENT_TRANSLATION_SUGGESTION_JOBS_COLLECTION,
            { contentId: 1, language: 1 },
            { unique: true }
        );
        await this.database.createIndex(
            CONTENT_TRANSLATION_SUGGESTION_JOBS_COLLECTION,
            { startedAt: 1 },
            { expireAfterSeconds: RETENTION_SECONDS }
        );
        await this.collection.updateMany(
            { status: 'running' },
            { $set: { status: 'failed', error: INTERRUPTED_MESSAGE, finishedAt: new Date() } }
        );

        return;
    }

    /**
     * Start a suggestion and return without waiting for the model. A run
     * already going for the same item and language is returned instead.
     *
     * @param typeId - The managed content type.
     * @param id - Core content id of the item.
     * @param language - Target language code.
     * @param actor - Who asked, recorded in the log with the run's cost.
     * @param reuse - Return a finished, unused suggestion made from the
     *   current English rather than paying for another. "Translate all" asks
     *   for this; the Suggest button does not, because pressing it again means
     *   the administrator wants a new answer.
     * @returns The job to follow.
     * @throws ContentError when the type is not translatable or the item does
     *   not exist, ContentTranslationInputError for an unusable language code.
     */
    async start(
        typeId: string,
        id: string,
        language: string,
        actor: IContentActor,
        reuse: boolean
    ): Promise<IContentTranslationSuggestionJob> {
        if (!LANGUAGE_CODE_PATTERN.test(language) || language === DEFAULT_LANGUAGE) {
            throw new ContentTranslationInputError(`"${language}" is not a language content can be translated into`);
        }
        const sourceHash = await this.readSourceHash(typeId, id);
        const existing = await this.collection.findOne({ contentId: id, language });
        const joinable = existing !== null && (
            this.isRunning(existing)
            || (reuse && existing.status === 'done' && existing.sourceHash === sourceHash)
        );

        let current: ISuggestionJobDocument;
        if (existing && joinable) {
            current = existing;
        } else {
            const fresh: ISuggestionJobDocument = {
                jobId: randomUUID(),
                typeId,
                contentId: id,
                language,
                status: 'running',
                sourceHash,
                suggestion: null,
                error: null,
                startedAt: new Date(),
                finishedAt: null
            };
            current = await this.claim(fresh, existing?.jobId ?? null);
            if (current.jobId === fresh.jobId) {
                // Not awaited: the caller must be answered before the model is.
                void this.run(fresh, actor);
            }
        }

        return this.toJob(current, sourceHash);
    }

    /**
     * Read the latest job for an item and language, for a browser following a
     * run or an editor checking for a suggestion nobody has used yet.
     *
     * @param typeId - The managed content type.
     * @param id - Core content id of the item.
     * @param language - Target language code.
     * @returns The job, or null when there is none.
     */
    async get(typeId: string, id: string, language: string): Promise<IContentTranslationSuggestionJob | null> {
        const doc = await this.collection.findOne({ typeId, contentId: id, language });
        let job: IContentTranslationSuggestionJob | null = null;
        if (doc) {
            // The English matters only once there is text to use, so a run
            // being polled does not reread the item every few seconds.
            const sourceHash = doc.status === 'done' ? await this.readSourceHash(typeId, id) : doc.sourceHash;
            job = this.toJob(doc, sourceHash);
        }

        return job;
    }

    /**
     * Drop a finished job once a translation has been saved, so the editor
     * stops offering text that was used or passed over. A running job is left
     * alone. A failure is logged and not thrown, because the save it follows
     * has already succeeded.
     *
     * @param id - Core content id of the item.
     * @param language - Language code that was saved.
     * @returns Resolves once the attempt is over.
     */
    async discard(id: string, language: string): Promise<void> {
        try {
            await this.collection.deleteOne({ contentId: id, language, status: { $ne: 'running' } });
        } catch (error) {
            this.logger.warn({ error, id, language }, 'Could not discard a used translation suggestion');
        }

        return;
    }

    /**
     * Store a new run in place of the job that was read, unless another
     * request got there first. Matching on the job id that was read, backed by
     * the unique index, is what stops two simultaneous requests both paying.
     *
     * @param fresh - The run to store.
     * @param replacedJobId - The job read beforehand, or null when there was none.
     * @returns The stored run: `fresh`, or the other request's.
     */
    private async claim(fresh: ISuggestionJobDocument, replacedJobId: string | null): Promise<ISuggestionJobDocument> {
        let stored = fresh;
        try {
            await this.collection.updateOne(
                {
                    contentId: fresh.contentId,
                    language: fresh.language,
                    jobId: replacedJobId ?? { $exists: false }
                },
                { $set: fresh },
                { upsert: true }
            );
        } catch (error) {
            const winner = (error as { code?: unknown }).code === DUPLICATE_KEY_CODE
                ? await this.collection.findOne({ contentId: fresh.contentId, language: fresh.language })
                : null;
            if (!winner) {
                throw error;
            }
            stored = winner;
        }

        return stored;
    }

    /**
     * Ask the model and record the outcome. Never rejects, because nothing
     * awaits it and an unhandled rejection would reach the whole process. The
     * outcome is written only while this run still owns the document.
     *
     * @param job - The stored run.
     * @param actor - Who asked.
     * @returns Resolves once the outcome is stored or the failure logged.
     */
    private async run(job: ISuggestionJobDocument, actor: IContentActor): Promise<void> {
        const { jobId, typeId, contentId: id, language } = job;
        let outcome: Pick<ISuggestionJobDocument, 'status' | 'suggestion' | 'error'>;
        try {
            const suggestion = await this.translations.suggestTranslation(typeId, id, language, actor);
            outcome = { status: 'done', suggestion, error: null };
        } catch (error) {
            this.logger.warn({ error, jobId, typeId, id, language }, 'Failed to suggest content translation');
            outcome = { status: 'failed', suggestion: null, error: error instanceof Error ? error.message : 'Unknown error' };
        }
        try {
            const finishedAt = new Date();
            await this.collection.updateOne({ jobId }, { $set: { ...outcome, finishedAt } });
            this.logger.info(
                { jobId, typeId, id, language, status: outcome.status, durationMs: finishedAt.getTime() - job.startedAt.getTime() },
                'Content translation suggestion job finished'
            );
        } catch (error) {
            this.logger.error({ error, jobId, typeId, id, language }, 'Could not store a translation suggestion');
        }

        return;
    }

    /**
     * Whether a job can still produce an answer. One past the longest possible
     * run lost its process without `initialize` seeing it.
     *
     * @param doc - The stored job.
     */
    private isRunning(doc: ISuggestionJobDocument): boolean {
        return doc.status === 'running' && Date.now() - doc.startedAt.getTime() < MAX_RUN_MS;
    }

    /**
     * Fingerprint the English a suggestion is made from, so a result can be
     * recognised as out of date after the English changes.
     *
     * @param typeId - The managed content type.
     * @param id - Core content id of the item.
     * @returns The fingerprint.
     * @throws ContentError when the type is not translatable or the item does not exist.
     */
    private async readSourceHash(typeId: string, id: string): Promise<string> {
        const { source } = await this.translations.getOverview(typeId, id);
        const values: TranslationValues = source.values;
        const ordered = source.fields.map((field) => [field.name, values[field.name] ?? null]);

        return createHash('sha256').update(JSON.stringify(ordered)).digest('hex');
    }

    /**
     * Turn a stored job into what the browser receives, reporting a run whose
     * process died as failed so nobody waits on it.
     *
     * @param doc - The stored job.
     * @param sourceHash - Fingerprint of the English now.
     * @returns The job.
     */
    private toJob(doc: ISuggestionJobDocument, sourceHash: string): IContentTranslationSuggestionJob {
        const interrupted = doc.status === 'running' && !this.isRunning(doc);

        return {
            id: doc.jobId,
            typeId: doc.typeId,
            contentId: doc.contentId,
            language: doc.language,
            status: interrupted ? 'failed' : doc.status,
            suggestion: doc.suggestion,
            error: interrupted ? INTERRUPTED_MESSAGE : doc.error,
            sourceChanged: doc.status === 'done' && doc.sourceHash !== sourceHash,
            startedAt: doc.startedAt.toISOString(),
            finishedAt: doc.finishedAt ? doc.finishedAt.toISOString() : null
        };
    }
}
