import type { IMigration, IMigrationContext } from '@/types';

/**
 * Add the Cloudflare region column to the ClickHouse `traffic_events` and
 * `traffic_goal_events` tables.
 *
 * **Why this migration exists.**
 * `cf_region` records the visitor's first-level region as a full ISO 3166-2
 * code, such as `US-TX` or `UA-43`, the same way `cf_ipcountry` records the
 * country. Cloudflare sends it only when a zone Transform Rule sets the
 * `x-client-region` header to `ip.src.region_code`. Some sanctions apply to
 * regions rather than whole countries, so the region is what shows whether
 * visitors from those places reach the site and with which codes they arrive.
 * NULL means not recorded: rows before this migration, rows before the
 * Transform Rule existed, and requests that bypassed Cloudflare.
 *
 * **Idempotent.** `ADD COLUMN IF NOT EXISTS` is a no-op on re-run. The column
 * sits outside both tables' `ORDER BY` keys, so this is a metadata change only.
 *
 * **Skip behavior.** Skipped with a message when `CLICKHOUSE_HOST` is unset,
 * matching the module's other ClickHouse migrations.
 *
 * **Deploy order.** Both serializers leave `cf_region` out of the insert when
 * it is NULL, so traffic and goals keep recording before this runs. Once the
 * Transform Rule is in place a row with a region would fail to insert, so run
 * this before creating the rule.
 *
 * **Rollback.**
 * ```sql
 * ALTER TABLE traffic_events DROP COLUMN cf_region;
 * ALTER TABLE traffic_goal_events DROP COLUMN cf_region;
 * ```
 * Forward-only by project convention.
 */
export const migration: IMigration = {
    id: '026_traffic_events_region_column',
    description:
        'Add LowCardinality(Nullable(String)) cf_region column to the ClickHouse traffic_events and ' +
        'traffic_goal_events tables, holding the Cloudflare first-level region as a full ISO 3166-2 code.',
    target: 'clickhouse',
    dependencies: [
        // `AFTER bot_rule` requires the bot_rule column to exist first.
        'module:traffic:021_traffic_events_bot_rule_column',
        'module:traffic:024_create_traffic_goal_events_table'
    ],

    /**
     * Add the column to both tables, or do nothing when ClickHouse is not configured.
     *
     * @param context - Migration context; only `clickhouse` is used, because
     *                  the columns live in ClickHouse rather than MongoDB.
     * @returns Resolves once both ALTERs have been issued or skipped.
     */
    async up(context: IMigrationContext): Promise<void> {
        if (!context.clickhouse) {
            console.log('[Migration 026] ClickHouse not configured — skipping cf_region column add');
        } else {
            await context.clickhouse.exec(`
                ALTER TABLE traffic_events
                    ADD COLUMN IF NOT EXISTS cf_region LowCardinality(Nullable(String)) AFTER bot_rule
            `);
            await context.clickhouse.exec(`
                ALTER TABLE traffic_goal_events
                    ADD COLUMN IF NOT EXISTS cf_region LowCardinality(Nullable(String)) AFTER country
            `);
            console.log('[Migration 026] Added traffic_events.cf_region and traffic_goal_events.cf_region');
        }
    }
};
