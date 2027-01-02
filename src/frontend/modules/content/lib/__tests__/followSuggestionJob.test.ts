/**
 * @fileoverview Tests for waiting on a background AI translation.
 *
 * Giving up too early hides a translation that has been paid for, and
 * returning the wrong one would publish it, so both are covered here.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { IContentTranslationSuggestion, IContentTranslationSuggestionJob } from '@/types';

const { getTranslationSuggestion } = vi.hoisted(() => ({ getTranslationSuggestion: vi.fn() }));
vi.mock('../../api/client', () => ({ getTranslationSuggestion }));

import { followSuggestionJob } from '../followSuggestionJob';

const suggestion = { values: { text: 'Hola' } } as unknown as IContentTranslationSuggestion;

/**
 * Build a job, running unless overridden.
 *
 * @param overrides - Fields the test cares about.
 * @returns The job.
 */
function job(overrides: Partial<IContentTranslationSuggestionJob> = {}): IContentTranslationSuggestionJob {
    return {
        id: 'job-1',
        typeId: 'core:page',
        contentId: 'page-1',
        language: 'es',
        status: 'running',
        suggestion: null,
        error: null,
        sourceChanged: false,
        startedAt: '2027-01-02T14:00:00.000Z',
        finishedAt: null,
        ...overrides
    };
}

describe('followSuggestionJob', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        getTranslationSuggestion.mockReset();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('returns an already finished job without asking the server', async () => {
        await expect(followSuggestionJob(job({ status: 'done', suggestion }))).resolves.toBe(suggestion);
        expect(getTranslationSuggestion).not.toHaveBeenCalled();
    });

    it('keeps waiting through refused checks', async () => {
        getTranslationSuggestion
            .mockResolvedValueOnce(job())
            .mockRejectedValueOnce(new Error('Too many requests'))
            .mockResolvedValueOnce(job({ status: 'done', suggestion }));
        const result = followSuggestionJob(job());
        await vi.advanceTimersByTimeAsync(15_000);

        await expect(result).resolves.toBe(suggestion);
    });

    it('gives up when checks keep failing', async () => {
        getTranslationSuggestion.mockRejectedValue(new Error('Too many requests'));
        const outcome = expect(followSuggestionJob(job())).rejects.toThrow('Too many requests');
        await vi.advanceTimersByTimeAsync(24 * 5_000);

        await outcome;
    });

    it('reports a failed, replaced, or out-of-date job as an error', async () => {
        await expect(followSuggestionJob(job({ status: 'failed', error: 'No provider' }))).rejects.toThrow('No provider');
        await expect(followSuggestionJob(job({ status: 'done', suggestion, sourceChanged: true }))).rejects.toThrow(/English changed/);

        getTranslationSuggestion.mockResolvedValue(job({ id: 'job-2', status: 'done', suggestion }));
        const replaced = expect(followSuggestionJob(job())).rejects.toThrow(/replaced/);
        await vi.advanceTimersByTimeAsync(5_000);
        await replaced;
    });

    it('stops and returns null when the caller aborts', async () => {
        const wait = new AbortController();
        const result = followSuggestionJob(job(), wait.signal);
        wait.abort();

        await expect(result).resolves.toBeNull();
        expect(getTranslationSuggestion).not.toHaveBeenCalled();
    });
});
