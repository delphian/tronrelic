/**
 * @fileoverview Pins what migration `004_transfer_counterparty_pattern_index` sends to ClickHouse.
 *
 * The migration is the only way an existing `tron._transfer` gets the
 * lookalike pattern index, and an operator runs it on production. It must add
 * the same index the `CREATE TABLE` statement declares, build it for the
 * stored parts, and do nothing on a deployment whose writer has not created
 * the table yet, which then gets the index from the `CREATE TABLE` itself.
 */

import { describe, it, expect, vi } from 'vitest';
import type { IClickHouseService } from '@/types';
import { transferPatternIndexSql } from '../chain-data/buildChainDataSchema.js';
import { migration } from '../migrations/004_transfer_counterparty_pattern_index.js';

/**
 * A fake ClickHouse connection that reports whether `tron._transfer` exists
 * and records every statement sent.
 *
 * @param tableExists - Whether the `system.tables` lookup finds the table.
 * @returns The fake and its statement spy.
 */
function createClickHouse(tableExists: boolean) {
    const exec = vi.fn(async (_statement: string) => undefined);
    const clickhouse = {
        query: vi.fn(async () => (tableExists ? [{ name: '_transfer' }] : [])),
        exec
    } as unknown as IClickHouseService;
    return { clickhouse, exec };
}

describe('migration 004_transfer_counterparty_pattern_index', () => {
    it('adds the declared index and builds it for the stored parts', async () => {
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        const { clickhouse, exec } = createClickHouse(true);

        await migration.up({ database: {} as never, clickhouse });

        expect(exec.mock.calls.map(([statement]) => statement)).toEqual([
            `ALTER TABLE tron._transfer ADD INDEX IF NOT EXISTS ${transferPatternIndexSql()}`,
            'ALTER TABLE tron._transfer MATERIALIZE INDEX idx_counterparty_pattern'
        ]);
    });

    it('changes nothing when the writer has not created the table yet', async () => {
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        const { clickhouse, exec } = createClickHouse(false);

        await migration.up({ database: {} as never, clickhouse });

        expect(exec).not.toHaveBeenCalled();
    });
});
