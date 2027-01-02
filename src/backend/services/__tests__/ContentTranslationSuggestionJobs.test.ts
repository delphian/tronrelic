/// <reference types="vitest" />

/**
 * @fileoverview Tests for background translation suggestions. Each run costs
 * money, so most of these cover the ways a run could be paid for twice or its
 * result lost: two requests at once, a closed tab, a restart, and English that
 * changed underneath a finished result.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { IContentActor, IContentTranslationSuggestion } from '@/types';
import {
    CONTENT_TRANSLATION_SUGGESTION_JOBS_COLLECTION,
    ContentTranslationSuggestionJobs
} from '../ContentTranslationSuggestionJobs.js';
import { createMockDatabaseService } from '../../tests/vitest/mocks/database-service.js';

const silentLogger: any = {
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined
};

const curator: IContentActor = { id: 'user-admin', kind: 'user', isCurator: true };

const suggestion: IContentTranslationSuggestion = {
    values: { text: 'Hola' },
    notes: null,
    providerId: 'sample-provider',
    model: 'sample-model',
    costUsd: 0.4,
    usage: { inputTokens: 1, outputTokens: 1 }
};

describe('ContentTranslationSuggestionJobs', () => {
    let database: ReturnType<typeof createMockDatabaseService>;
    let english: string;
    let suggestTranslation: ReturnType<typeof vi.fn>;
    let finish: (value: IContentTranslationSuggestion) => void;
    let jobs: ContentTranslationSuggestionJobs;

    beforeEach(() => {
        database = createMockDatabaseService();
        english = 'Hello';
        suggestTranslation = vi.fn(() => new Promise((resolve) => { finish = resolve; }));
        const translations: any = {
            getOverview: async () => ({ source: { fields: [{ name: 'text' }], values: { text: english } } }),
            suggestTranslation
        };
        jobs = new ContentTranslationSuggestionJobs(database, translations, silentLogger);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    /** Start a job for the one item and language these tests use. */
    const start = (reuse = false) => jobs.start('core:page', 'page-1', 'es', curator, reuse);

    /** Read that job back. */
    const read = () => jobs.get('core:page', 'page-1', 'es');

    /** Finish the running model call and wait for its result to be stored. */
    const complete = async () => {
        finish(suggestion);
        await vi.waitFor(async () => expect((await read())?.status).toBe('done'));
    };

    it('answers before the model does, then keeps the result', async () => {
        const job = await start();
        expect(job).toMatchObject({ status: 'running', suggestion: null, finishedAt: null });

        await complete();
        expect(await read()).toMatchObject({ id: job.id, status: 'done', suggestion, sourceChanged: false });
    });

    it('joins a running job instead of paying for a second', async () => {
        const first = await start();
        const second = await start();

        expect(second.id).toBe(first.id);
        expect(suggestTranslation).toHaveBeenCalledTimes(1);
    });

    it('returns the other job when a simultaneous request stored one first', async () => {
        const collection = database.getCollection(CONTENT_TRANSLATION_SUGGESTION_JOBS_COLLECTION);
        vi.spyOn(collection, 'updateOne').mockImplementationOnce(async () => {
            await collection.insertOne({
                jobId: 'winner', typeId: 'core:page', contentId: 'page-1', language: 'es', status: 'running',
                sourceHash: 'x', suggestion: null, error: null, startedAt: new Date(), finishedAt: null
            });
            throw Object.assign(new Error('duplicate key'), { code: 11000 });
        });

        expect((await start()).id).toBe('winner');
        expect(suggestTranslation).not.toHaveBeenCalled();
    });

    it('reuses a finished result only when asked and only while the English matches', async () => {
        const first = await start();
        await complete();
        expect((await start(true)).id).toBe(first.id);

        english = 'Hello again';
        expect((await read())?.sourceChanged).toBe(true);
        const second = await start(true);
        expect(second.id).not.toBe(first.id);

        await complete();
        expect((await start(false)).id).not.toBe(second.id);
        expect(suggestTranslation).toHaveBeenCalledTimes(3);
    });

    it('reports why a run failed', async () => {
        suggestTranslation.mockRejectedValueOnce(new Error('No provider'));
        await start();

        await vi.waitFor(async () => expect(await read()).toMatchObject({ status: 'failed', error: 'No provider' }));
    });

    it('closes jobs a previous process left running', async () => {
        await start();
        await jobs.initialize();

        expect(await read()).toMatchObject({ status: 'failed', error: expect.stringContaining('restarted') });
    });

    it('stops reporting a job as running once it is older than any run can last', async () => {
        const first = await start();
        vi.useFakeTimers({ now: Date.now() + 13 * 60 * 1000, toFake: ['Date'] });

        expect((await read())?.status).toBe('failed');
        expect((await start()).id).not.toBe(first.id);
    });

    it('discards a finished job but leaves a running one alone', async () => {
        await start();
        await jobs.discard('page-1', 'es');
        expect((await read())?.status).toBe('running');

        await complete();
        await jobs.discard('page-1', 'es');
        expect(await read()).toBeNull();
    });

    it('refuses English and malformed language codes', async () => {
        await expect(jobs.start('core:page', 'page-1', 'en', curator, false)).rejects.toThrow(/not a language/);
        await expect(jobs.start('core:page', 'page-1', '$ne', curator, false)).rejects.toThrow(/not a language/);
    });
});
