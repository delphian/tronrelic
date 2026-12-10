/**
 * useLatestRead Hook
 *
 * The traffic admin panels reload whenever the window, the bot filter, or a
 * panel's own input changes, and on every tick of the shared refresh clock.
 * Requests can finish out of order, so a slow answer for an old window could
 * land after a fast answer for the new one and put the wrong figures on
 * screen. This hook runs one loader at a time and keeps only the answer to the
 * newest request. The previous data stays on screen while a reload runs, so a
 * panel never blanks during a refresh.
 */

'use client';

import { useEffect, useRef, useState } from 'react';

/**
 * The state of one read: its latest data, its error, and whether a request is
 * running.
 */
export interface ILatestRead<T> {
    /** The newest successful result, or null before the first one arrives or when there is nothing to load. */
    data: T | null;
    /** The newest request's error message, or null when it succeeded. */
    error: string | null;
    /** True while the newest request is running. */
    loading: boolean;
}

/**
 * Hold one read's result, its error, and whether it is loading, discarding a
 * response that a newer request has superseded.
 *
 * The caller memoizes the loader so it changes only when an input it closes
 * over changes, such as the window or the refresh signal; each new loader
 * starts a new request.
 *
 * @param load - Fetches the data for the current inputs, or null when there is
 *   nothing to fetch yet, such as no goal selected.
 * @returns The latest data, the error message, and the loading flag.
 */
export function useLatestRead<T>(load: (() => Promise<T>) | null): ILatestRead<T> {
    const [data, setData] = useState<T | null>(null);
    const [error, setError] = useState<string | null>(null);
    // Starts true when there is something to load, so the first render shows
    // "Loading" rather than flashing the empty message before the effect runs.
    const [loading, setLoading] = useState(load !== null);
    const requestId = useRef(0);

    /**
     * Run the loader whenever it is replaced, which happens when an input it
     * closes over changes, and clear the data when there is nothing to load.
     */
    useEffect(() => {
        const id = ++requestId.current;
        if (load) {
            setLoading(true);
            setError(null);
            load()
                .then(result => {
                    if (id === requestId.current) setData(result);
                })
                .catch((err: unknown) => {
                    if (id === requestId.current) setError(err instanceof Error ? err.message : 'Failed to load');
                })
                .finally(() => {
                    if (id === requestId.current) setLoading(false);
                });
        } else {
            setData(null);
            setLoading(false);
        }
    }, [load]);

    return { data, error, loading };
}
