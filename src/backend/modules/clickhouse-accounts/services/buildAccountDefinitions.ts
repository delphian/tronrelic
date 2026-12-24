/**
 * @fileoverview The ClickHouse accounts this platform declares.
 *
 * Accounts are declared here, in reviewed code, rather than created from the
 * admin page. An account only matters if some code connects as it, and its
 * grants decide what it can read at all, so adding one or widening its grants
 * should go through code review. An admin can tune a managed account's limits
 * from the admin page, up to the ceilings stated here.
 */

import type { IClickHouseAccountDefinition } from '@/types';

/** Id of the observed account the shared connection uses. */
export const DEFAULT_ACCOUNT_ID = 'default';

/** Id of the managed account AI agents read chain data through. */
export const AI_AGENT_ACCOUNT_ID = 'ai-agent';

/** Id of the managed account the `/a/<address>` page reads chain data through. */
export const ADDRESS_EXPLORER_ACCOUNT_ID = 'address-explorer';

/** Id of the managed account the counterparty check reads chain data through. */
export const COUNTERPARTY_CHECK_ACCOUNT_ID = 'counterparty-check';

/** Id of the managed account the fees paid check reads chain data through. */
export const FEES_PAID_ACCOUNT_ID = 'fees-paid';

/**
 * Id of the managed account the resource markets plugin's flash rental watcher
 * job reads chain data through. The plugin names the account by this text,
 * because a plugin may not import core's source.
 */
export const FLASH_RENTAL_WATCHER_ACCOUNT_ID = 'flash-rental-watcher';

/**
 * Id of the managed account the Tron Village plugin reads chain data through.
 * The plugin names the account by this text, because a plugin may not import
 * core's source.
 */
export const TRON_VILLAGE_ACCOUNT_ID = 'tron-village';

/**
 * Build the list of declared accounts.
 *
 * The `default` account takes its ClickHouse user name from the running
 * connection, because operators can point `CLICKHOUSE_USER` at another user.
 * It is observed rather than managed: the chain writer, migrations, table
 * creation, and the admin table browser all use it, and a limit that cut off
 * one of the writer's inserts would leave a gap in the chain data.
 *
 * The `ai-agent` account can read the `tron` chain database and nothing else.
 * Its starting limits keep one query to a few seconds and a bounded scan, and
 * its concurrency limit is what bounds its total load on the server: however
 * many quota keys callers use, no more than that many of its queries run at
 * once.
 *
 * The `address-explorer` account serves the signed-in address page with the
 * same grants and per-query limits. It is a separate account so visitors and
 * AI agents cannot use up each other's concurrency slots or hourly quota. The
 * page passes the visitor's user id as the quota key, so the hourly limits
 * apply to each visitor separately, and its higher concurrency limit is what
 * bounds the page's total load on the server.
 *
 * The `counterparty-check` account serves the tools module's counterparty
 * check on the same terms as the address page, and is separate from it for the
 * same reason: one signed-in check runs about seven chain reads at once, and a
 * busy check page must not take the address page's concurrency slots.
 *
 * The `fees-paid` account serves the tools module's fees paid check, the one
 * chain read a signed-out visitor can start. It is separate so that public
 * traffic can never take the slots or quota of the signed-in pages. A
 * signed-out caller's quota key is a hash of their network range, which many
 * visitors can share, so its hourly query limit starts at twice the other
 * accounts'. The concurrency limit is still what bounds its total load.
 *
 * The `flash-rental-watcher` account serves one scheduled job in the resource
 * markets plugin, which pairs TRX and USDT payments with energy delegations
 * across the whole chain every ten minutes. It is a separate account so a
 * chain-wide scan runs under limits of its own and cannot take a visitor's or
 * an agent's slots or quota. Its per-query limits are larger than the other
 * accounts', because each query reads a full day of the delegation tables and
 * of one payment table. Measured on 2026-12-17 over the trailing 24 hours, on
 * two threads: the TRX query read 18.9 million rows and 1.71 GiB, used 1.14
 * GiB of memory, and took 8.1 seconds; the USDT query read 28.8 million rows
 * and 3.49 GiB, used 1.00 GiB of memory, and took 11.5 seconds. The memory
 * limit starts at 3 GB so a busier day still fits, and its ceiling stays at
 * 4 GB because the production server had about 8 GiB of memory available that
 * day. Its hourly limits are smaller, because the job makes three queries
 * every ten minutes, about 310 million rows an hour, and no caller chooses
 * its quota key.
 *
 * The `tron-village` account serves the Tron Village plugin: a job that counts
 * new blocks every minute, and a public page that shows single blocks. Both
 * read only `tron.transaction`, `tron.transaction_info`, and `tron.block` by
 * block number, so each query is small. The largest counts one hour of blocks:
 * about 740,000 rows and 160 MB, measured on ClickHouse 24.3 with 330,000
 * made-up transactions. The hourly query limit is higher than the other
 * accounts', because the job makes about 1,300 queries an hour while it fills
 * in the stored history. The job and the page pass separate quota keys, so
 * visitors cannot use up the job's quota.
 *
 * @param rootUser - The ClickHouse user the shared connection authenticates as.
 * @returns Every declared account, in the order the admin page lists them.
 */
export function buildAccountDefinitions(rootUser: string): IClickHouseAccountDefinition[] {
    const definitions: IClickHouseAccountDefinition[] = [
        {
            id: DEFAULT_ACCOUNT_ID,
            label: 'Application',
            description:
                'The shared connection the application uses for chain data writes, migrations, table ' +
                'creation, and the admin table browser. Observed only, so no limit can interrupt a chain write.',
            clickhouseUser: rootUser
        },
        {
            id: AI_AGENT_ACCOUNT_ID,
            label: 'AI agent',
            description:
                'Read-only access to the tron chain database for AI tools. ClickHouse enforces its ' +
                'per-query limits and hourly quota, so a tool cannot run a query these limits forbid.',
            clickhouseUser: 'tronrelic_ai_agent',
            policy: {
                grants: ['tron.*'],
                defaultDatabase: 'tron',
                poolSize: 2,
                defaultLimits: {
                    maxExecutionSeconds: 10,
                    maxRowsToRead: 50_000_000,
                    maxBytesToRead: 5_000_000_000,
                    maxMemoryBytes: 1_000_000_000,
                    maxThreads: 2,
                    maxResultRows: 5_000,
                    maxConcurrentQueries: 2,
                    hourlyQueries: 600,
                    hourlyReadRows: 2_000_000_000,
                    hourlyExecutionSeconds: 600
                },
                ceilings: {
                    maxExecutionSeconds: 60,
                    maxRowsToRead: 500_000_000,
                    maxBytesToRead: 50_000_000_000,
                    maxMemoryBytes: 4_000_000_000,
                    maxThreads: 8,
                    maxResultRows: 100_000,
                    maxConcurrentQueries: 8,
                    hourlyQueries: 5_000,
                    hourlyReadRows: 20_000_000_000,
                    hourlyExecutionSeconds: 3_600
                }
            }
        },
        {
            id: ADDRESS_EXPLORER_ACCOUNT_ID,
            label: 'Address page',
            description:
                'Read-only access to the tron chain database for the signed-in /a/<address> page. Each ' +
                'visitor has their own hourly quota; the concurrency limit caps the page\'s total load.',
            clickhouseUser: 'tronrelic_address_explorer',
            policy: {
                grants: ['tron.*'],
                defaultDatabase: 'tron',
                poolSize: 4,
                defaultLimits: {
                    maxExecutionSeconds: 10,
                    maxRowsToRead: 50_000_000,
                    maxBytesToRead: 5_000_000_000,
                    maxMemoryBytes: 1_000_000_000,
                    maxThreads: 2,
                    maxResultRows: 5_000,
                    maxConcurrentQueries: 4,
                    hourlyQueries: 600,
                    hourlyReadRows: 2_000_000_000,
                    hourlyExecutionSeconds: 600
                },
                ceilings: {
                    maxExecutionSeconds: 60,
                    maxRowsToRead: 500_000_000,
                    maxBytesToRead: 50_000_000_000,
                    maxMemoryBytes: 4_000_000_000,
                    maxThreads: 8,
                    maxResultRows: 100_000,
                    maxConcurrentQueries: 8,
                    hourlyQueries: 5_000,
                    hourlyReadRows: 20_000_000_000,
                    hourlyExecutionSeconds: 3_600
                }
            }
        },
        {
            id: COUNTERPARTY_CHECK_ACCOUNT_ID,
            label: 'Counterparty check',
            description:
                'Read-only access to the tron chain database for the signed-in counterparty check tool. Each ' +
                'visitor has their own hourly quota; the concurrency limit caps the tool\'s total load.',
            clickhouseUser: 'tronrelic_counterparty_check',
            policy: {
                grants: ['tron.*'],
                defaultDatabase: 'tron',
                poolSize: 4,
                defaultLimits: {
                    maxExecutionSeconds: 10,
                    maxRowsToRead: 50_000_000,
                    maxBytesToRead: 5_000_000_000,
                    maxMemoryBytes: 1_000_000_000,
                    maxThreads: 2,
                    maxResultRows: 5_000,
                    maxConcurrentQueries: 4,
                    hourlyQueries: 600,
                    hourlyReadRows: 2_000_000_000,
                    hourlyExecutionSeconds: 600
                },
                ceilings: {
                    maxExecutionSeconds: 60,
                    maxRowsToRead: 500_000_000,
                    maxBytesToRead: 50_000_000_000,
                    maxMemoryBytes: 4_000_000_000,
                    maxThreads: 8,
                    maxResultRows: 100_000,
                    maxConcurrentQueries: 8,
                    hourlyQueries: 5_000,
                    hourlyReadRows: 20_000_000_000,
                    hourlyExecutionSeconds: 3_600
                }
            }
        },
        {
            id: FEES_PAID_ACCOUNT_ID,
            label: 'Fees paid check',
            description:
                'Read-only access to the tron chain database for the public fees paid tool. A signed-in visitor ' +
                'has their own hourly quota and signed-out visitors share one per network range; the ' +
                'concurrency limit caps the tool\'s total load.',
            clickhouseUser: 'tronrelic_fees_paid',
            policy: {
                grants: ['tron.*'],
                defaultDatabase: 'tron',
                poolSize: 4,
                defaultLimits: {
                    maxExecutionSeconds: 10,
                    maxRowsToRead: 50_000_000,
                    maxBytesToRead: 5_000_000_000,
                    maxMemoryBytes: 1_000_000_000,
                    maxThreads: 2,
                    maxResultRows: 5_000,
                    maxConcurrentQueries: 4,
                    hourlyQueries: 1_200,
                    hourlyReadRows: 2_000_000_000,
                    hourlyExecutionSeconds: 600
                },
                ceilings: {
                    maxExecutionSeconds: 60,
                    maxRowsToRead: 500_000_000,
                    maxBytesToRead: 50_000_000_000,
                    maxMemoryBytes: 4_000_000_000,
                    maxThreads: 8,
                    maxResultRows: 100_000,
                    maxConcurrentQueries: 8,
                    hourlyQueries: 5_000,
                    hourlyReadRows: 20_000_000_000,
                    hourlyExecutionSeconds: 3_600
                }
            }
        },
        {
            id: FLASH_RENTAL_WATCHER_ACCOUNT_ID,
            label: 'Flash rental watcher',
            description:
                'Read-only access to the tron chain database for the resource markets plugin\'s flash rental ' +
                'watcher job, which pairs TRX and USDT payments with energy delegations chain-wide every ten minutes. ' +
                'Its limits keep that scan from taking resources block sync needs.',
            clickhouseUser: 'tronrelic_flash_rental_watcher',
            policy: {
                grants: ['tron.*'],
                defaultDatabase: 'tron',
                poolSize: 2,
                defaultLimits: {
                    maxExecutionSeconds: 60,
                    maxRowsToRead: 100_000_000,
                    maxBytesToRead: 10_000_000_000,
                    maxMemoryBytes: 3_000_000_000,
                    maxThreads: 2,
                    maxResultRows: 20_000,
                    maxConcurrentQueries: 2,
                    hourlyQueries: 120,
                    hourlyReadRows: 1_000_000_000,
                    hourlyExecutionSeconds: 600
                },
                ceilings: {
                    maxExecutionSeconds: 300,
                    maxRowsToRead: 1_000_000_000,
                    maxBytesToRead: 50_000_000_000,
                    maxMemoryBytes: 4_000_000_000,
                    maxThreads: 4,
                    maxResultRows: 100_000,
                    maxConcurrentQueries: 4,
                    hourlyQueries: 1_000,
                    hourlyReadRows: 20_000_000_000,
                    hourlyExecutionSeconds: 3_600
                }
            }
        },
        {
            id: TRON_VILLAGE_ACCOUNT_ID,
            label: 'Tron Village',
            description:
                'Read-only access to the tron chain database for the Tron Village plugin: its job that counts new ' +
                'blocks every minute, and its public page that shows single blocks. All visitors share one hourly ' +
                'quota, separate from the job\'s.',
            clickhouseUser: 'tronrelic_tron_village',
            policy: {
                grants: ['tron.*'],
                defaultDatabase: 'tron',
                poolSize: 4,
                defaultLimits: {
                    maxExecutionSeconds: 30,
                    maxRowsToRead: 20_000_000,
                    maxBytesToRead: 5_000_000_000,
                    maxMemoryBytes: 1_500_000_000,
                    maxThreads: 2,
                    maxResultRows: 50_000,
                    maxConcurrentQueries: 4,
                    hourlyQueries: 3_000,
                    hourlyReadRows: 5_000_000_000,
                    hourlyExecutionSeconds: 1_800
                },
                ceilings: {
                    maxExecutionSeconds: 60,
                    maxRowsToRead: 500_000_000,
                    maxBytesToRead: 50_000_000_000,
                    maxMemoryBytes: 4_000_000_000,
                    maxThreads: 8,
                    maxResultRows: 100_000,
                    maxConcurrentQueries: 8,
                    hourlyQueries: 5_000,
                    hourlyReadRows: 20_000_000_000,
                    hourlyExecutionSeconds: 3_600
                }
            }
        }
    ];

    return definitions;
}
