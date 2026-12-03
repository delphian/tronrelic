/**
 * @fileoverview Adds the lookalike pattern skip index to the existing `tron._transfer` table.
 *
 * The writer creates `_transfer` with `CREATE … IF NOT EXISTS`, which never
 * changes a table that is already there, so a deployment created before the
 * index existed needs this migration. Without it, the counterparty check's
 * lookalike search reads every transfer of every contact it searches and is
 * refused as too large for any address with an exchange among its contacts.
 *
 * It runs two statements:
 * - `ADD INDEX IF NOT EXISTS`, which applies to parts written from then on.
 * - `MATERIALIZE INDEX`, which builds the index for the parts already stored.
 *   ClickHouse runs it as a background mutation that reads only the
 *   `counterparty` column and writes the index files beside the existing
 *   columns, so the statement returns at once. Its progress shows in
 *   `system.mutations`. A part the mutation has not reached yet is read in
 *   full, so the search speeds up as the mutation advances.
 *
 * The index definition is imported rather than written out here, because the
 * index works only while it matches the expression the query uses. Safe to
 * repeat. Skipped with a log line when ClickHouse is not configured, or when
 * the writer has not created the table yet, since it will then create the
 * table with the index.
 *
 * @module backend/modules/blockchain/migrations/004_transfer_counterparty_pattern_index
 */

import type { IMigration, IMigrationContext } from '@/types';
import {
    CHAIN_DATA_DATABASE,
    TRANSFER_PATTERN_INDEX,
    TRANSFER_TABLE,
    transferPatternIndexSql
} from '../chain-data/buildChainDataSchema.js';

/** Names this migration in each log line. */
const LOG_PREFIX = '[Migration blockchain 004]';

export const migration: IMigration = {
    id: '004_transfer_counterparty_pattern_index',
    description:
        'Add a bloom-filter skip index on the lookalike pattern of tron._transfer.counterparty, and build it ' +
        'for the stored data in a background mutation. Lets the counterparty check\'s lookalike search skip ' +
        'the transfers of busy contacts instead of reading all of them.',
    target: 'clickhouse',
    dependencies: [],

    /**
     * Add the index and start building it for the stored parts, when the table exists.
     *
     * @param context - Supplies the ClickHouse connection the statements run on.
     * @returns Nothing; the change lives in ClickHouse.
     */
    async up(context: IMigrationContext): Promise<void> {
        const clickhouse = context.clickhouse;
        if (!clickhouse) {
            console.log(`${LOG_PREFIX} ClickHouse not configured — skipping the transfer pattern index`);
        } else {
            const rows = await clickhouse.query<{ name: string }>(
                'SELECT name FROM system.tables WHERE database = {db:String} AND name = {table:String}',
                { db: CHAIN_DATA_DATABASE, table: TRANSFER_TABLE }
            );
            const table = `${CHAIN_DATA_DATABASE}.${TRANSFER_TABLE}`;
            if (rows.length === 0) {
                console.log(`${LOG_PREFIX} ${table} does not exist yet — the writer will create it with the index`);
            } else {
                await clickhouse.exec(`ALTER TABLE ${table} ADD INDEX IF NOT EXISTS ${transferPatternIndexSql()}`);
                await clickhouse.exec(`ALTER TABLE ${table} MATERIALIZE INDEX ${TRANSFER_PATTERN_INDEX}`);
                console.log(`${LOG_PREFIX} ${table} has ${TRANSFER_PATTERN_INDEX}; building it for stored parts in a background mutation`);
            }
        }
    }
};
