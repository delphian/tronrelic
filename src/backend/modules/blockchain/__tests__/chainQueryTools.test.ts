/**
 * Unit tests for the chain query AI tools, run against a fake ClickHouse reader.
 *
 * The tools are the boundary between a model and the chain data, so these
 * tests pin what the model is promised: arguments reach ClickHouse only as
 * query parameters, each read is charged to the calling run's quota key,
 * amounts arrive converted and priced, limit errors come back as instructions
 * rather than failures, and the trace search respects time order and keeps
 * its partial graph when a hop is stopped.
 */
import { describe, it, expect, vi } from 'vitest';
import { formatClickHouseDateTime64Utc } from '../../../lib/formatClickHouseDateTime64Utc.js';
import { logger } from '../logger.js';
import { summarizeCoverage, type ICoverageRow } from '../chain-query/ChainCoverageReader.js';
import type { IChainWindow } from '../chain-query/chainQueryInput.js';
import { buildChainQueryTools } from '../chain-query/registerChainQueryAiTools.js';
import { buildAddressCounterpartiesTool } from '../chain-query/tools/buildAddressCounterpartiesTool.js';
import { buildAddressTransfersTool } from '../chain-query/tools/buildAddressTransfersTool.js';
import { buildTraceFlowTool } from '../chain-query/tools/buildTraceFlowTool.js';
import { AI_TOOL_NAMES } from '../chain-query/tools/chainQueryToolShared.js';
import { buildToolkit, CONTEXT, NOW, OTHER, PEER, USDT, WALLET } from './chainQueryTestToolkit.js';

/**
 * A `tron._transfer` row as the transfers query returns it.
 *
 * @param overrides - Fields that differ from a 1.5 USDT transfer out to PEER.
 * @returns The row.
 */
function transferRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        block_number: '29000',
        block_timestamp: '2026-09-24 11:00:00.000',
        tx_id: 'aa'.repeat(32),
        source: 'log',
        event_index: 0,
        direction: 'out',
        counterparty: PEER,
        asset_type: 'trc20',
        token: USDT,
        amount_text: '1500000',
        ...overrides
    };
}

describe('chain query tools', () => {
    it('registers every tool under its owner-prefixed name, classified as a read of untrusted content', () => {
        const { toolkit } = buildToolkit(() => []);
        const tools = buildChainQueryTools(toolkit);

        expect(tools.map(tool => tool.name).sort()).toEqual(Object.values(AI_TOOL_NAMES).sort());
        for (const tool of tools) {
            expect(tool.capability).toEqual(expect.objectContaining({ sideEffect: 'read', surfacesUntrustedContent: true }));
        }
    });

    it('offers no tool that takes SQL from the model', () => {
        const { toolkit } = buildToolkit(() => []);
        const tools = buildChainQueryTools(toolkit);

        // Model-written SQL could reach system.* tables the ai-agent account can read.
        for (const tool of tools) {
            const properties = Object.keys((tool.inputSchema as { properties?: Record<string, unknown> }).properties ?? {});
            expect(properties, tool.name).not.toContain('sql');
        }
    });
});

describe(AI_TOOL_NAMES.addressTransfers, () => {
    it('charges reads to the run, converts and prices amounts, and attaches tags', async () => {
        const { toolkit, reads } = buildToolkit(() => [transferRow()]);
        const tool = buildAddressTransfersTool(toolkit);

        const result = await tool.handler({ address: WALLET, token: USDT }, undefined, CONTEXT) as Record<string, unknown>;

        expect(result.success).toBe(true);
        const transferRead = reads.find(read => read.sql.includes('tron._transfer'));
        expect(transferRead?.params).toEqual(expect.objectContaining({ address: WALLET, assetType: 'trc20', token: USDT }));
        // The model's values reach ClickHouse only as parameters.
        expect(transferRead?.sql).not.toContain(WALLET);
        expect(reads.every(read => read.quotaKey === 'run-1')).toBe(true);
        expect(result.transfers).toEqual([expect.objectContaining({
            time: '2026-09-24T11:00:00.000Z',
            counterparty: PEER,
            token: USDT,
            amount: { raw: '1500000', value: '1.5' },
            // Today has no close yet, so yesterday's is used and named.
            usd: { usd: 1.5, priceDay: '2026-09-23' }
        })]);
        expect(result.addressTags).toEqual({ [PEER]: ['ofac:sdn'] });
        expect(result.tokens).toEqual({ [USDT]: expect.objectContaining({ decimals: 6, status: 'resolved' }) });
        expect(result.cost).toEqual(expect.objectContaining({ queries: reads.length }));
    });

    it('charges reads to the entry point quota key ahead of the run id', async () => {
        const { toolkit, reads } = buildToolkit(() => [transferRow()]);
        const tool = buildAddressTransfersTool(toolkit);

        await tool.handler({ address: WALLET }, undefined, { triggerPath: 'mcp', quotaKey: 'mcp-user:u1', queryId: 'run-1' });

        expect(reads.length).toBeGreaterThan(0);
        expect(reads.every(read => read.quotaKey === 'mcp-user:u1')).toBe(true);
    });

    it('reports truncation with a cursor that continues after the last row', async () => {
        const { toolkit, reads } = buildToolkit(() => [transferRow(), transferRow({ tx_id: 'bb'.repeat(32) })]);
        const tool = buildAddressTransfersTool(toolkit);

        const first = await tool.handler({ address: WALLET, limit: 1 }, undefined, CONTEXT) as Record<string, unknown>;
        expect(first.truncated).toBe(true);
        expect(first.returned).toBe(1);

        await tool.handler({ address: WALLET, limit: 1, cursor: first.nextCursor }, undefined, CONTEXT);
        const secondRead = reads.filter(read => read.sql.includes('tron._transfer')).pop();
        expect(secondRead?.params).toEqual(expect.objectContaining({ cTx: 'aa'.repeat(32), cTime: '2026-09-24 11:00:00.000' }));
    });

    it('answers a bad argument with an input error and runs no query', async () => {
        const { toolkit, reads } = buildToolkit(() => []);
        const tool = buildAddressTransfersTool(toolkit);

        const badAddress = await tool.handler({ address: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6u' }, undefined, CONTEXT) as Record<string, unknown>;
        const minWithoutToken = await tool.handler({ address: WALLET, minAmount: '10' }, undefined, CONTEXT) as Record<string, unknown>;

        expect(badAddress).toEqual(expect.objectContaining({ success: false, errorKind: 'input' }));
        expect(minWithoutToken).toEqual(expect.objectContaining({ success: false, errorKind: 'input' }));
        expect(reads).toHaveLength(0);
    });

    it('turns a ClickHouse limit error into advice the model can act on', async () => {
        const { toolkit } = buildToolkit(() => {
            throw Object.assign(new Error('Limit for rows to read exceeded'), { code: '158' });
        });
        const tool = buildAddressTransfersTool(toolkit);

        const result = await tool.handler({ address: WALLET }, undefined, CONTEXT) as Record<string, unknown>;

        expect(result).toEqual(expect.objectContaining({ success: false, errorKind: 'limit' }));
        expect(String(result.error)).toContain('TOO_MANY_ROWS');
        expect(String(result.error)).toContain('Shorten the window');
        // The ledger is sorted by address then token, so a token filter
        // genuinely narrows this tool's read and the advice may say so.
        expect(String(result.error)).toContain('token filter');
    });

    /**
     * Callers such as the counterparty check show a limit hit as "too busy to
     * read", so without this warning the limit that fired is visible only in
     * ClickHouse's own query log.
     */
    it('logs a limit hit with the ClickHouse code, error, account, tool, and query id', async () => {
        const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
        const { toolkit } = buildToolkit(() => {
            throw Object.assign(new Error('Timeout exceeded: elapsed 10.2 seconds'), { code: '159' });
        });

        const result = await buildAddressTransfersTool(toolkit).handler({ address: WALLET }, undefined, CONTEXT) as Record<string, unknown>;

        const failedQueryId = (result.cost as { failedQueryIds: string[] }).failedQueryIds[0];
        expect(warn).toHaveBeenCalledTimes(1);
        const [fields, message] = warn.mock.calls[0] as unknown as [Record<string, unknown>, string];
        expect(fields).toEqual(expect.objectContaining({
            code: 159,
            reason: 'size',
            account: 'ai-agent',
            tool: AI_TOOL_NAMES.addressTransfers,
            clickhouseQueryId: failedQueryId,
            runId: 'run-1'
        }));
        expect(String((fields.error as Error).message)).toContain('Timeout exceeded');
        expect(message).toContain(AI_TOOL_NAMES.addressTransfers);
        expect(message).toContain('ClickHouse code 159');
        warn.mockRestore();
    });

    it('reports a failed query in cost, with an id an operator can look up', async () => {
        const { toolkit } = buildToolkit(() => {
            throw Object.assign(new Error('Memory limit exceeded'), { code: '241' });
        });

        const result = await buildAddressTransfersTool(toolkit).handler({ address: WALLET }, undefined, CONTEXT) as Record<string, unknown>;

        const cost = result.cost as { queries: number; queryIds: string[]; failedQueries: number; failedQueryIds: string[] };
        expect(cost.failedQueries).toBe(1);
        expect(cost.failedQueryIds).toHaveLength(1);
        expect(cost.failedQueryIds[0]).toMatch(/^[0-9a-f-]{36}$/);
        expect(cost.queryIds.at(-1)).toBe(cost.failedQueryIds[0]);
        expect(cost.queries).toBe(cost.queryIds.length);
    });

    it('gives each tool advice matching what its reads grow with', async () => {
        /**
         * Fail the tool's own query the way ClickHouse does when the account's
         * memory limit stops it, so the test sees the advice that tool gives.
         */
        const memoryError = (): never => {
            throw Object.assign(new Error('Memory limit exceeded'), { code: '241' });
        };
        const tools = buildChainQueryTools(buildToolkit(memoryError).toolkit);
        const contractActivity = tools.find(tool => tool.name === AI_TOOL_NAMES.contractActivity)!;

        const result = await contractActivity.handler({ contract: USDT, view: 'methods', hours: 72 }, undefined, CONTEXT) as Record<string, unknown>;

        expect(String(result.error)).toContain('MEMORY_LIMIT_EXCEEDED');
        // Its read covers every call in the window, so a less active contract
        // would not help, and the advice must not send the model after one.
        expect(String(result.error)).not.toContain('less active');
        expect(String(result.error)).toContain('Only a shorter window helps');
    });
});

describe(AI_TOOL_NAMES.addressCounterparties, () => {
    it('flags a counterparty that shares its first and last characters with another', async () => {
        const lookalike = 'TAUN6FwrnwwmaEqYcckffC7wYmbaS6cBiX'.slice(0, 4) + 'xxxxxxxxxxxxxxxxxxxxxxxxxx' + 'cBiX';
        const { toolkit } = buildToolkit(() => [{
            counterparty: PEER,
            direction: 'out',
            asset_type: 'trc20',
            token: USDT,
            transfers: '3',
            transactions: '3',
            total: '3000000',
            first_at: '2026-09-24 01:00:00.000',
            last_at: '2026-09-24 11:00:00.000',
            total_groups: '1',
            lookalike_group: [PEER, lookalike]
        }]);
        const tool = buildAddressCounterpartiesTool(toolkit);

        const result = await tool.handler({ address: WALLET }, undefined, CONTEXT) as Record<string, unknown>;

        expect(result.counterparties).toEqual([expect.objectContaining({
            counterparty: PEER,
            total: { raw: '3000000', value: '3' },
            resemblesCounterparties: [lookalike]
        })]);
        expect((result.notes as string[]).some(note => note.includes('address poisoning'))).toBe(true);
    });

    it('refuses to sort by amount across tokens', async () => {
        const { toolkit } = buildToolkit(() => []);
        const result = await buildAddressCounterpartiesTool(toolkit).handler({ address: WALLET, sortBy: 'amount' }, undefined, CONTEXT) as Record<string, unknown>;

        expect(result).toEqual(expect.objectContaining({ success: false, errorKind: 'input' }));
    });
});

describe(AI_TOOL_NAMES.traceFlow, () => {
    /**
     * An edge row as the hop query returns it.
     *
     * @param address - The frontier address the edge leaves.
     * @param counterparty - Where it goes.
     * @param firstAt - When funds first moved along it.
     * @returns The row.
     */
    function edgeRow(address: string, counterparty: string, firstAt: string): Record<string, unknown> {
        return {
            address,
            counterparty,
            transfers: '1',
            total: '2000000',
            first_at: firstAt,
            last_at: firstAt,
            branches_available: '1'
        };
    }

    it('expands hop by hop, carrying each address\'s arrival time forward', async () => {
        const hopParams: Record<string, unknown>[] = [];
        const { toolkit } = buildToolkit((_sql, params) => {
            hopParams.push(params);
            return hopParams.length === 1
                ? [edgeRow(WALLET, PEER, '2026-09-24 02:00:00.000')]
                : [edgeRow(PEER, OTHER, '2026-09-24 05:00:00.000')];
        });

        const result = await buildTraceFlowTool(toolkit).handler({ address: WALLET, token: USDT }, undefined, CONTEXT) as Record<string, unknown>;

        expect(hopParams[1]).toEqual(expect.objectContaining({
            frontier: [PEER],
            // PEER's outgoing transfers count only from when funds reached it.
            bounds: ['2026-09-24 02:00:00.000'],
            visited: [WALLET, PEER],
            direction: 'out'
        }));
        expect(result.hopsCompleted).toBe(2);
        expect(result.edges).toEqual([
            expect.objectContaining({ from: WALLET, to: PEER, hop: 1, amount: { raw: '2000000', value: '2' } }),
            expect.objectContaining({ from: PEER, to: OTHER, hop: 2 })
        ]);
        expect(result.nodes).toEqual(expect.arrayContaining([
            expect.objectContaining({ address: WALLET, expanded: true }),
            expect.objectContaining({ address: OTHER, expanded: false, notExpandedBecause: 'hop limit reached' })
        ]));
    });

    it('keeps the graph built so far when a later hop hits a limit', async () => {
        let hop = 0;
        const { toolkit } = buildToolkit(() => {
            hop += 1;
            if (hop === 2) {
                throw Object.assign(new Error('timeout'), { code: '159' });
            }
            return [edgeRow(WALLET, PEER, '2026-09-24 02:00:00.000')];
        });

        const result = await buildTraceFlowTool(toolkit).handler({ address: WALLET, token: USDT, hops: 3 }, undefined, CONTEXT) as Record<string, unknown>;

        expect(result.success).toBe(true);
        expect(result.hopsCompleted).toBe(1);
        expect(String(result.stoppedReason)).toContain('Hop 2 was not completed');
        expect(result.edges).toHaveLength(1);
        expect(result.nodes).toEqual(expect.arrayContaining([
            expect.objectContaining({ address: PEER, expanded: false, notExpandedBecause: 'trace stopped early' })
        ]));
    });
});

describe('summarizeCoverage', () => {
    /**
     * Build a coverage row whose stored data stops short of the window's end,
     * which is the shape a missing tail of blocks produces: the block counts
     * agree, and only the newest stored time shows anything is absent.
     *
     * @param window - The window being summarized, whose start the row echoes.
     * @param shortByMs - How far before the window's end the newest stored block sits.
     * @returns The row the coverage query would return for that window.
     */
    function rowEndingShort(window: IChainWindow, shortByMs: number): ICoverageRow {
        return {
            first_block: '1000',
            last_block: '1199',
            present: '200',
            without_receipts: '0',
            first_at: formatClickHouseDateTime64Utc(window.from),
            last_at: formatClickHouseDateTime64Utc(new Date(window.to.getTime() - shortByMs))
        };
    }

    it('allows the emit buffer lead at the live head but not in a settled window', () => {
        const live: IChainWindow = { from: new Date(NOW.getTime() - 3_600_000), to: NOW, clampedToRetention: false };
        const historical: IChainWindow = {
            from: new Date(NOW.getTime() - 7_200_000),
            to: new Date(NOW.getTime() - 3_600_000),
            clampedToRetention: false
        };

        expect(summarizeCoverage(rowEndingShort(live, 120_000), live, NOW.getTime()).complete).toBe(true);
        expect(summarizeCoverage(rowEndingShort(historical, 120_000), historical, NOW.getTime()).complete).toBe(false);
    });
});
