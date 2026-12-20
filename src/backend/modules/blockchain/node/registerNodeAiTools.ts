/**
 * @fileoverview Registering the `blockchain-node-*` tools on the core AI tool registry.
 *
 * The tools let an AI agent read a TRON node live: one transaction, an
 * account's state and delegations, its full transaction, token, and internal
 * transaction history, any block, a contract's events, settings, and code,
 * and the answer to a read-only contract call. They cover what the stored
 * chain data cannot, which is anything older than its window and anything as
 * it is right now. The registry is published by the AI tools module during
 * its `run()` phase, after this is called, so the tools subscribe to its
 * presence with `watch()` rather than resolving it once.
 */
import type {
    IAiTool,
    IAiToolRegistry,
    IBlockchainNodeService,
    IServiceRegistry,
    ITransactionDetailService,
    ServiceWatchDisposer
} from '@/types';
import { logger } from '../logger.js';
import { buildTransactionTool } from '../transaction-ai-tools.js';
import { buildCallContractTool } from './tools/buildCallContractTool.js';
import { buildGetAccountTool } from './tools/buildGetAccountTool.js';
import { buildGetContractTool } from './tools/buildGetContractTool.js';
import { buildGetDelegationsTool } from './tools/buildGetDelegationsTool.js';
import { buildGetNodeBlockTool } from './tools/buildGetNodeBlockTool.js';
import { buildListAccountInternalTransactionsTool } from './tools/buildListAccountInternalTransactionsTool.js';
import { buildListAccountTokenTransfersTool } from './tools/buildListAccountTokenTransfersTool.js';
import { buildListAccountTransactionsTool } from './tools/buildListAccountTransactionsTool.js';
import { buildListContractEventsTool } from './tools/buildListContractEventsTool.js';
import { NODE_TOOL_PROVIDER_ID } from './tools/nodeToolShared.js';

/**
 * Build every node tool.
 *
 * @param nodeService - Live node reads.
 * @param detailService - Cached single-transaction reads.
 * @returns The tools, in the order the admin page lists them: transaction,
 *   account, history, block, then contract tools.
 */
export function buildNodeAiTools(nodeService: IBlockchainNodeService, detailService: ITransactionDetailService): IAiTool[] {
    return [
        buildTransactionTool(detailService),
        buildGetAccountTool(nodeService),
        buildGetDelegationsTool(nodeService),
        buildListAccountTransactionsTool(nodeService),
        buildListAccountTokenTransfersTool(nodeService),
        buildListAccountInternalTransactionsTool(nodeService),
        buildGetNodeBlockTool(nodeService),
        buildListContractEventsTool(nodeService),
        buildGetContractTool(nodeService),
        buildCallContractTool(nodeService)
    ];
}

/**
 * Register the node tools whenever the core `'ai-tools'` registry is available.
 *
 * Each tool is unregistered before it is registered, so the registry coming
 * back (an operator toggling it, a hot reload) does not trip the duplicate-name
 * guard. A tool that fails to register is logged and skipped rather than
 * thrown, because AI tooling is optional and must not stop core from starting.
 *
 * @param serviceRegistry - The registry to watch for `'ai-tools'`.
 * @param nodeService - Live node reads.
 * @param detailService - Cached single-transaction reads.
 * @returns Disposer that removes the watch subscription.
 */
export function registerNodeAiTools(
    serviceRegistry: IServiceRegistry,
    nodeService: IBlockchainNodeService,
    detailService: ITransactionDetailService
): ServiceWatchDisposer {
    const tools = buildNodeAiTools(nodeService, detailService);

    return serviceRegistry.watch<IAiToolRegistry>('ai-tools', {
        onAvailable: (registry) => {
            for (const tool of tools) {
                try {
                    registry.unregisterTool(tool.name);
                    registry.registerTool(tool, NODE_TOOL_PROVIDER_ID);
                } catch (error) {
                    logger.error({ error, tool: tool.name }, 'Failed to register a blockchain node AI tool');
                }
            }
            logger.info({ tools: tools.map(tool => tool.name) }, 'Registered blockchain node AI tools');
        }
    });
}
