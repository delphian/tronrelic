/// <reference types="vitest" />

/**
 * @fileoverview Unit tests for the first-touch store.
 *
 * The network-mismatch rule condition and the classifier's forged-referrer
 * check both depend on this store recalling a cookie's page load, and on it
 * staying bounded in memory.
 */

import { describe, it, expect } from 'vitest';
import { FirstTouchStore, type IFirstTouchSnapshot } from '../services/first-touch-store.js';

const TID = '550e8400-e29b-41d4-a716-446655440000';

/**
 * Build a page-load snapshot, so each test states only the fields it is about.
 *
 * @param overrides - Fields to change for one test.
 * @returns A complete snapshot.
 */
function snapshot(overrides: Partial<IFirstTouchSnapshot> = {}): IFirstTouchSnapshot {
    return { asn: 1, country: null, ipHash: null, forgedSearchReferrer: false, at: 1, ...overrides };
}

describe('FirstTouchStore', () => {
    it('recalls a remembered page load whole, ignoring the tid\'s case', () => {
        const store = new FirstTouchStore();
        const pageLoad = snapshot({ asn: 12849, country: 'IL', ipHash: '0123456789abcdef', forgedSearchReferrer: true, at: 1000 });
        store.remember(TID, pageLoad);

        expect(store.recall(TID.toUpperCase(), 2000)).toEqual(pageLoad);
    });

    it('returns null for an unknown tid', () => {
        expect(new FirstTouchStore().recall(TID, 1000)).toBeNull();
    });

    it('forgets an entry once it expires', () => {
        const store = new FirstTouchStore(10, 500);
        store.remember(TID, snapshot({ country: 'SG', at: 1000 }));

        expect(store.recall(TID, 1600)).toBeNull();
    });

    it('drops the oldest entry once full', () => {
        const store = new FirstTouchStore(2);
        store.remember('a', snapshot({ asn: 1, at: 1 }));
        store.remember('b', snapshot({ asn: 2, at: 2 }));
        store.remember('c', snapshot({ asn: 3, at: 3 }));

        expect(store.recall('a', 4)).toBeNull();
        expect(store.recall('b', 4)?.asn).toBe(2);
        expect(store.recall('c', 4)?.asn).toBe(3);
    });

    it('treats a rewrite as the newest entry', () => {
        const store = new FirstTouchStore(2);
        store.remember('a', snapshot({ asn: 1, at: 1 }));
        store.remember('b', snapshot({ asn: 2, at: 2 }));
        store.remember('a', snapshot({ asn: 9, at: 3 }));
        store.remember('c', snapshot({ asn: 3, at: 4 }));

        expect(store.recall('b', 5)).toBeNull();
        expect(store.recall('a', 5)?.asn).toBe(9);
    });
});
