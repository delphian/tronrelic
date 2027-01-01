/**
 * @fileoverview Reads a collection of frequent snapshots as one reading per
 * UTC day, for history graphs.
 *
 * The parameter collections gain a snapshot every ten minutes and never expire
 * one, so reading the whole history for every refresh would cost more each
 * month. A finished day never changes, so each day is read from the database
 * once, and a refresh reads only from the newest day already held.
 */

import type { IDatabaseService } from '@/types';
import { logger } from './logger.js';

/** How long a history is served before the newest day is read again, matching the ten-minute fetch jobs. */
const HISTORY_TTL_MS = 600_000;

/** Which snapshots to read, and which of their fields. */
export interface IDailySnapshotSource<TField extends string> {
    /** Collection holding the snapshots, each dated by `fetchedAt`. */
    collection: string;

    /** Filter choosing usable snapshots, such as one network's. It must not name `fetchedAt`, which the reader sets. */
    match: Record<string, unknown>;

    /** Name to return each value under, mapped to the path it is stored at. */
    fields: Record<TField, string>;
}

/** One UTC day's last snapshot, cut to the source's fields. */
export type DailySnapshot<TField extends string> = { day: string } & Record<TField, number>;

/**
 * Keeps one collection's daily history in memory and brings it up to date on
 * request.
 */
export class DailySnapshotHistory<TField extends string> {
    /** Every day read so far, oldest first. Kept when a refresh fails, so the next one reads only what is missing. */
    private held: DailySnapshot<TField>[] = [];
    /** The newest refresh, held as its promise so callers arriving together share one read. Null when the next caller must refresh. */
    private current: Promise<DailySnapshot<TField>[]> | null = null;
    private expiry = 0;

    /**
     * @param database - Database service the snapshots are read through.
     * @param source - The collection, filter, and fields to read.
     */
    constructor(
        private readonly database: IDatabaseService,
        private readonly source: IDailySnapshotSource<TField>
    ) {}

    /**
     * Return the whole history, reading whatever is new.
     *
     * A failed read is not remembered, so the next caller tries again.
     *
     * @returns One entry per UTC day that has a usable snapshot, oldest first.
     *   Each is the day's last snapshot, so the newest entry is the current
     *   reading. Shared between callers, so it must not be changed.
     * @throws The database error when the read fails.
     */
    public async read(): Promise<DailySnapshot<TField>[]> {
        if (!this.current || this.expiry < Date.now()) {
            const refresh = this.refresh();
            this.current = refresh;
            this.expiry = Date.now() + HISTORY_TTL_MS;
            refresh.catch(error => {
                logger.error({ error, collection: this.source.collection }, 'Failed to read daily snapshot history');
                if (this.current === refresh) {
                    this.current = null;
                }
            });
        }
        return this.current;
    }

    /** Make the next caller read the newest day again, for a caller that knows a snapshot was just stored. */
    public invalidate(): void {
        this.current = null;
    }

    /**
     * Read from the newest day already held to now, and join it to the days
     * before.
     *
     * The newest held day is read again because it may have gained snapshots
     * since.
     *
     * @returns The complete history.
     */
    private async refresh(): Promise<DailySnapshot<TField>[]> {
        const from = this.held[this.held.length - 1]?.day ?? null;
        const group: Record<string, unknown> = {
            _id: { $dateToString: { format: '%Y-%m-%d', date: '$fetchedAt' } }
        };
        for (const [name, path] of Object.entries<string>(this.source.fields)) {
            group[name] = { $last: `$${path}` };
        }

        const rows = await this.database
            .getCollection(this.source.collection)
            .aggregate<{ _id: string } & Record<TField, number>>([
                {
                    $match: {
                        ...this.source.match,
                        ...(from ? { fetchedAt: { $gte: new Date(`${from}T00:00:00.000Z`) } } : {})
                    }
                },
                { $sort: { fetchedAt: 1 } },
                { $group: group },
                { $sort: { _id: 1 } }
            ])
            .toArray();

        const fresh = rows.map(({ _id, ...values }) => ({ day: _id, ...values }) as unknown as DailySnapshot<TField>);
        const firstFresh = fresh[0]?.day;
        this.held = firstFresh ? [...this.held.filter(entry => entry.day < firstFresh), ...fresh] : this.held;
        return this.held;
    }
}
