/**
 * @fileoverview Live reads from a TRON node and its history index, decoded into domain types.
 *
 * The platform's own chain data covers a short window, so an account's state
 * now, its full history, an old block, or a contract's code has to come from
 * a node. This service is the one place that reads them, so input checks,
 * decoding, and paging rules are written once for every caller: AI tools,
 * modules, and plugins through the service registry as `'blockchain-node'`.
 *
 * - `/wallet/*` endpoints are java-tron's own; `/v1/*` listings are TronGrid's index, which a bare node does not serve.
 * - java-tron answers bad input with HTTP 200 and an `Error` field; the index answers with `success: false`. Both are thrown.
 * - Index listings page with an opaque `fingerprint` and return at most 200 rows.
 * - Every request shares the client's queue with block sync, so per-call request counts are capped.
 */
import TronWeb from 'tronweb';
import type {
    IBlockchainNodeService,
    INodeAccount,
    INodeAccountHistoryQuery,
    INodeAccountTransaction,
    INodeBlock,
    INodeContract,
    INodeContractCallRequest,
    INodeContractCallResult,
    INodeContractEvent,
    INodeContractEventQuery,
    INodeDelegationPage,
    INodeInternalTransaction,
    INodePage,
    INodeTokenTransfer
} from '@/types';
import { toHexAddress, toVerifiedBase58 } from '../../../lib/tron-address.js';
import { protoList, protoRecord, protoText } from '../protobufValues.js';
import { decodeAccountTransaction } from './decodeAccountTransaction.js';
import { decodeContractCallResult } from './decodeContractCallResult.js';
import { decodeContractEvent } from './decodeContractEvent.js';
import { decodeIndexedInternalTransaction } from './decodeIndexedInternalTransaction.js';
import { decodeNodeAccount } from './decodeNodeAccount.js';
import { decodeNodeBlock } from './decodeNodeBlock.js';
import { decodeNodeContract } from './decodeNodeContract.js';
import { decodeNodeDelegation } from './decodeNodeDelegation.js';
import { decodeTokenTransfer } from './decodeTokenTransfer.js';
import type { INodeTransport } from './INodeTransport.js';
import { NodeQueryInputError } from './NodeQueryInputError.js';
import { splitAbiTuple } from './splitAbiTuple.js';

/** Page sizes: each listing row costs nothing extra, but each delegation pair is one request. */
export const NODE_LIMITS = {
    history: { default: 50, max: 200 },
    delegations: { default: 10, max: 25 },
    blockTransactions: { default: 20, max: 100 }
} as const;

/** The address java-tron runs a read-only call as when the caller names none. */
const ZERO_ADDRESS = 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb';

/** An index cursor: TronGrid's fingerprints are base58 text. */
const INDEX_CURSOR = /^[A-Za-z0-9]{1,1024}$/;

/** A Solidity method signature: a name, then its parameter types in parentheses. */
const FUNCTION_SIGNATURE = /^[A-Za-z_$][A-Za-z0-9_$]{0,63}\(([A-Za-z0-9,[\]() ]{0,512})\)$/;

/** An ABI type such as `uint256`, `address[]`, or `(address,uint256)`. */
const ABI_TYPE = /^[A-Za-z0-9[\]() ,]{1,128}$/;

/** An event name as Solidity allows it. */
const EVENT_NAME = /^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/;

/** Most ABI-encoded argument bytes a call may carry, as hex characters. */
const MAX_PARAMETER_HEX = 20_000;

/** Most arguments or output types one call may name. */
const MAX_ABI_VALUES = 16;

/**
 * Reads accounts, delegations, history, blocks, events, and contracts from a
 * TRON node, and runs read-only contract calls. Singleton; wire it with
 * `setDependencies` at startup.
 */
export class BlockchainNodeService implements IBlockchainNodeService {
    private static instance: BlockchainNodeService | null = null;

    /** Inject the transport that carries every request. */
    private constructor(private readonly transport: INodeTransport) {}

    /**
     * Create the singleton on first call. Later calls are ignored, so the
     * instance every caller shares is configured once.
     *
     * @param transport - Sends the node and index requests, normally `TronGridClient`.
     */
    public static setDependencies(transport: INodeTransport): void {
        if (!BlockchainNodeService.instance) {
            BlockchainNodeService.instance = new BlockchainNodeService(transport);
        }
    }

    /**
     * Return the singleton.
     *
     * @returns The service.
     * @throws When `setDependencies` has not run.
     */
    public static getInstance(): BlockchainNodeService {
        if (!BlockchainNodeService.instance) {
            throw new Error('BlockchainNodeService.setDependencies() must be called before getInstance()');
        }
        return BlockchainNodeService.instance;
    }

    /** {@inheritDoc IBlockchainNodeService.getAccount} */
    async getAccount(address: string): Promise<INodeAccount | null> {
        const base58 = requireAddress(address, 'address');
        const account = await this.node('/wallet/getaccount', { address: base58, visible: true });
        let decoded: INodeAccount | null = null;

        if (protoText(account.address)) {
            const resource = await this.node('/wallet/getaccountresource', { address: base58, visible: true });
            decoded = decodeNodeAccount(account, resource);
        }

        return decoded;
    }

    /** {@inheritDoc IBlockchainNodeService.getDelegations} */
    async getDelegations(address: string, page: { limit?: number; cursor?: string } = {}): Promise<INodeDelegationPage> {
        const base58 = requireAddress(address, 'address');
        const limit = readLimit(page.limit, NODE_LIMITS.delegations);
        const index = await this.node('/wallet/getdelegatedresourceaccountindexv2', { value: base58, visible: true });
        const delegatedTo = readAddressList(index.toAccounts);
        const receivedFrom = readAddressList(index.fromAccounts);
        const pairs = [
            ...delegatedTo.map(to => ({ from: base58, to })),
            ...receivedFrom.map(from => ({ from, to: base58 }))
        ];
        const offset = readOffsetCursor(page.cursor, pairs.length);
        const replies = await Promise.all(
            pairs.slice(offset, offset + limit).map(pair => this.node('/wallet/getdelegatedresourcev2', {
                fromAddress: pair.from,
                toAddress: pair.to,
                visible: true
            }))
        );

        return {
            address: base58,
            delegatedToCount: delegatedTo.length,
            receivedFromCount: receivedFrom.length,
            items: replies.flatMap(reply => protoList(reply.delegatedResource).map(decodeNodeDelegation)),
            nextCursor: offset + limit < pairs.length ? String(offset + limit) : null
        };
    }

    /** {@inheritDoc IBlockchainNodeService.listAccountTransactions} */
    async listAccountTransactions(query: INodeAccountHistoryQuery): Promise<INodePage<INodeAccountTransaction>> {
        const { address, params } = readHistoryQuery(query, false);
        const reply = await this.index(`/v1/accounts/${address}/transactions`, params);
        return {
            items: reply.rows.map(decodeAccountTransaction).filter((row): row is INodeAccountTransaction => row !== null),
            nextCursor: reply.nextCursor
        };
    }

    /** {@inheritDoc IBlockchainNodeService.listAccountTokenTransfers} */
    async listAccountTokenTransfers(query: INodeAccountHistoryQuery): Promise<INodePage<INodeTokenTransfer>> {
        const { address, params } = readHistoryQuery(query, true);
        const reply = await this.index(`/v1/accounts/${address}/transactions/trc20`, params);
        return { items: reply.rows.map(decodeTokenTransfer), nextCursor: reply.nextCursor };
    }

    /** {@inheritDoc IBlockchainNodeService.listAccountInternalTransactions} */
    async listAccountInternalTransactions(query: INodeAccountHistoryQuery): Promise<INodePage<INodeInternalTransaction>> {
        const { address, params } = readHistoryQuery(query, false);
        const reply = await this.index(`/v1/accounts/${address}/internal-transactions`, params);
        return { items: reply.rows.map(row => decodeIndexedInternalTransaction(row)), nextCursor: reply.nextCursor };
    }

    /** {@inheritDoc IBlockchainNodeService.getBlock} */
    async getBlock(query: { number?: number; offset?: number; limit?: number }): Promise<INodeBlock | null> {
        const number = query.number === undefined ? undefined : readInteger(query.number, 'number', 0, 1e10);
        const offset = query.offset === undefined ? 0 : readInteger(query.offset, 'offset', 0, 100_000);
        const limit = readLimit(query.limit, NODE_LIMITS.blockTransactions);
        const reply = await this.node('/wallet/getblock', number === undefined
            ? { detail: true }
            : { id_or_num: String(number), detail: true });
        return decodeNodeBlock(reply, offset, limit);
    }

    /** {@inheritDoc IBlockchainNodeService.listContractEvents} */
    async listContractEvents(query: INodeContractEventQuery): Promise<INodePage<INodeContractEvent>> {
        const contractAddress = requireAddress(query.contractAddress, 'contractAddress');
        const params: Record<string, string | number | boolean> = {
            ...pageParams(query),
            ...timeParams(query.since, query.until, 'min_block_timestamp', 'max_block_timestamp')
        };
        if (query.eventName !== undefined) {
            if (typeof query.eventName !== 'string' || !EVENT_NAME.test(query.eventName)) {
                throw new NodeQueryInputError('eventName must be an event name such as "Transfer": letters, digits, and underscores, at most 64 characters.');
            }
            params.event_name = query.eventName;
        }
        if (query.blockNumber !== undefined) {
            params.block_number = readInteger(query.blockNumber, 'blockNumber', 0, 1e10);
        }
        const reply = await this.index(`/v1/contracts/${contractAddress}/events`, params);
        return { items: reply.rows.map(decodeContractEvent), nextCursor: reply.nextCursor };
    }

    /** {@inheritDoc IBlockchainNodeService.getContract} */
    async getContract(address: string): Promise<INodeContract | null> {
        const base58 = requireAddress(address, 'address');
        const reply = await this.node('/wallet/getcontractinfo', { value: base58, visible: true });
        return decodeNodeContract(reply);
    }

    /** {@inheritDoc IBlockchainNodeService.callContract} */
    async callContract(request: INodeContractCallRequest): Promise<INodeContractCallResult> {
        const contractAddress = requireAddress(request.contractAddress, 'contractAddress');
        const callerAddress = request.callerAddress === undefined ? ZERO_ADDRESS : requireAddress(request.callerAddress, 'callerAddress');
        const signature = readFunctionSignature(request.functionSignature);
        const parameter = readCallParameter(request, signature.parameterTypes);
        const outputTypes = readAbiTypes(request.outputTypes, 'outputTypes');
        const payload: Record<string, unknown> = {
            owner_address: callerAddress,
            contract_address: contractAddress,
            function_selector: signature.text,
            parameter,
            visible: true
        };
        if (request.callValueSun !== undefined) {
            payload.call_value = readInteger(request.callValueSun, 'callValueSun', 0, Number.MAX_SAFE_INTEGER);
        }
        const reply = await this.node('/wallet/triggerconstantcontract', payload);
        return decodeContractCallResult(reply, outputTypes);
    }

    /**
     * Send one node request and throw when java-tron refused it, because
     * java-tron reports bad input with HTTP 200 and an `Error` field.
     *
     * @param path - The endpoint.
     * @param payload - The request body.
     * @returns The reply.
     */
    private async node(path: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
        const reply = protoRecord(await this.transport.nodePost<unknown>(path, payload));
        if (typeof reply.Error === 'string') {
            throw new Error(`The node refused ${path}: ${reply.Error}`);
        }
        return reply;
    }

    /**
     * Send one index request and return its rows and next cursor, throwing
     * when the index reports a failure in a successful reply.
     *
     * @param path - The endpoint.
     * @param params - The query string parameters.
     * @returns The rows and the cursor for the next page, null on the last one.
     */
    private async index(path: string, params: Record<string, string | number | boolean>): Promise<{ rows: unknown[]; nextCursor: string | null }> {
        const reply = protoRecord(await this.transport.indexGet<unknown>(path, params));
        if (reply.success === false) {
            throw new Error(`The index refused ${path}: ${protoText(reply.error) ?? 'no reason given'}`);
        }
        return {
            rows: Array.isArray(reply.data) ? reply.data : [],
            nextCursor: protoText(protoRecord(reply.meta).fingerprint) ?? null
        };
    }
}

/**
 * Require a real TRON address, so a mistyped one is reported as such rather
 * than read as an account with nothing in it.
 *
 * @param value - The address as given.
 * @param field - The field name, for the message.
 * @returns The address in base58.
 */
function requireAddress(value: unknown, field: string): string {
    const base58 = typeof value === 'string' ? toVerifiedBase58(value) : null;
    if (!base58) {
        throw new NodeQueryInputError(`${field} must be a TRON address: base58 starting with T, 34 characters, with a valid checksum.`);
    }
    return base58;
}

/**
 * Read a whole number within a range.
 *
 * @param value - The number as given.
 * @param field - The field name, for the message.
 * @param min - Smallest value allowed.
 * @param max - Largest value allowed.
 * @returns The number.
 */
function readInteger(value: unknown, field: string, min: number, max: number): number {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
        throw new NodeQueryInputError(`${field} must be a whole number from ${min} to ${max}.`);
    }
    return value;
}

/** Read a page size, falling back to the default when none is given. */
function readLimit(value: unknown, bounds: { default: number; max: number }): number {
    return value === undefined ? bounds.default : readInteger(value, 'limit', 1, bounds.max);
}

/**
 * Read a delegation cursor, which is the position of the next counterparty.
 *
 * @param cursor - The cursor from the previous page, if any.
 * @param total - How many counterparties there are now.
 * @returns The position to start from.
 */
function readOffsetCursor(cursor: unknown, total: number): number {
    let offset = 0;
    if (cursor !== undefined) {
        offset = typeof cursor === 'string' && /^\d{1,6}$/.test(cursor) ? Number(cursor) : -1;
        if (offset < 0 || offset > total) {
            throw new NodeQueryInputError('cursor must be the nextCursor of an earlier page for this address.');
        }
    }
    return offset;
}

/** Read a list of base58 addresses from a node reply, dropping anything that is not one. */
function readAddressList(value: unknown): string[] {
    return Array.isArray(value)
        ? value.map(entry => (typeof entry === 'string' ? toVerifiedBase58(entry) : null)).filter((entry): entry is string => entry !== null)
        : [];
}

/**
 * Turn a history query into the index's parameters, after checking each field.
 *
 * @param query - The query as given.
 * @param allowTokenContract - True for the token listing, the only one that filters by token.
 * @returns The account and the parameters.
 */
function readHistoryQuery(query: INodeAccountHistoryQuery, allowTokenContract: boolean): { address: string; params: Record<string, string | number | boolean> } {
    const address = requireAddress(query?.address, 'address');
    const params: Record<string, string | number | boolean> = {
        ...pageParams(query),
        ...timeParams(query.since, query.until, 'min_timestamp', 'max_timestamp')
    };
    if (query.direction !== undefined) {
        if (query.direction !== 'from' && query.direction !== 'to') {
            throw new NodeQueryInputError('direction must be "from" or "to"; omit it for both.');
        }
        params[query.direction === 'from' ? 'only_from' : 'only_to'] = true;
    }
    if (query.tokenContract !== undefined) {
        if (!allowTokenContract) {
            throw new NodeQueryInputError('tokenContract applies only to token transfer listings.');
        }
        params.contract_address = requireAddress(query.tokenContract, 'tokenContract');
    }
    return { address, params };
}

/**
 * Read the paging, order, and confirmation fields every listing shares.
 *
 * @param query - The fields as given.
 * @returns The index's parameters for them.
 */
function pageParams(query: { order?: unknown; limit?: unknown; cursor?: unknown; onlyConfirmed?: unknown }): Record<string, string | number | boolean> {
    const order = query.order ?? 'desc';
    if (order !== 'asc' && order !== 'desc') {
        throw new NodeQueryInputError('order must be "asc" or "desc".');
    }
    if (query.onlyConfirmed !== undefined && typeof query.onlyConfirmed !== 'boolean') {
        throw new NodeQueryInputError('onlyConfirmed must be true or false.');
    }
    const params: Record<string, string | number | boolean> = {
        limit: readLimit(query.limit, NODE_LIMITS.history),
        order_by: `block_timestamp,${order}`
    };
    if (query.onlyConfirmed !== false) {
        params.only_confirmed = true;
    }
    if (query.cursor !== undefined) {
        if (typeof query.cursor !== 'string' || !INDEX_CURSOR.test(query.cursor)) {
            throw new NodeQueryInputError('cursor must be the nextCursor of an earlier page of the same query.');
        }
        params.fingerprint = query.cursor;
    }
    return params;
}

/**
 * Read a time window into the index's millisecond bounds.
 *
 * @param since - Earliest time, if any.
 * @param until - Latest time, if any.
 * @param minKey - The index's name for the lower bound.
 * @param maxKey - The index's name for the upper bound.
 * @returns The bounds that were given.
 */
function timeParams(since: unknown, until: unknown, minKey: string, maxKey: string): Record<string, number> {
    const params: Record<string, number> = {};
    for (const [value, key, field] of [[since, minKey, 'since'], [until, maxKey, 'until']] as const) {
        if (value !== undefined) {
            if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
                throw new NodeQueryInputError(`${field} must be a valid time.`);
            }
            params[key] = value.getTime();
        }
    }
    if (params[minKey] !== undefined && params[maxKey] !== undefined && params[minKey] > params[maxKey]) {
        throw new NodeQueryInputError('since must not be later than until.');
    }
    return params;
}

/**
 * Check a method signature and split out its parameter types.
 *
 * @param value - The signature as given, such as `balanceOf(address)`.
 * @returns The signature without spaces, and its parameter list.
 */
function readFunctionSignature(value: unknown): { text: string; parameterTypes: string } {
    const text = typeof value === 'string' ? value.replace(/\s+/g, '') : '';
    const match = FUNCTION_SIGNATURE.exec(text);
    if (!match) {
        throw new NodeQueryInputError('functionSignature must be a method signature such as "balanceOf(address)", with parameter types and no names.');
    }
    return { text, parameterTypes: match[1] };
}

/**
 * Build the call's ABI-encoded arguments from either form the caller may give.
 *
 * Typed arguments are checked against the signature's own types, so a call
 * never runs with arguments encoded for a different method.
 *
 * The size cap is checked on the encoded result, whichever form it came from.
 * A `bytes`, `string`, or array argument can encode to as large a payload as
 * raw hex can, and that payload goes through the node queue block sync shares.
 *
 * @param request - The call as given.
 * @param parameterTypes - The signature's parameter list.
 * @returns The encoded arguments as hex without `0x`, empty when there are none.
 */
function readCallParameter(request: INodeContractCallRequest, parameterTypes: string): string {
    let parameter = '';
    if (request.parameterHex !== undefined && request.arguments !== undefined) {
        throw new NodeQueryInputError('Give either arguments or parameterHex, not both.');
    }
    if (request.parameterHex !== undefined) {
        const hex = typeof request.parameterHex === 'string' ? request.parameterHex.replace(/^0x/, '') : '';
        if (!/^([0-9a-fA-F]{64})*$/.test(hex)) {
            throw new NodeQueryInputError('parameterHex must be ABI-encoded hex in 32-byte words.');
        }
        parameter = hex;
    } else if (request.arguments !== undefined) {
        const args = Array.isArray(request.arguments) ? request.arguments : null;
        if (!args || args.length > MAX_ABI_VALUES) {
            throw new NodeQueryInputError(`arguments must be a list of at most ${MAX_ABI_VALUES} { type, value } entries.`);
        }
        const types = readAbiTypes(args.map(arg => arg?.type), 'arguments[].type');
        if (types.join(',') !== parameterTypes) {
            throw new NodeQueryInputError(`The argument types (${types.join(',')}) must match the signature's parameter types (${parameterTypes}).`);
        }
        const values = args.map((arg, index) => normalizeAbiAddresses(types[index], arg.value));
        try {
            parameter = TronWeb.utils.abi.encodeParams(types, values).replace(/^0x/, '');
        } catch (error) {
            throw new NodeQueryInputError(`An argument does not fit its type: ${error instanceof Error ? error.message.slice(0, 200) : 'encoding failed'}.`);
        }
    } else if (parameterTypes !== '') {
        throw new NodeQueryInputError(`The method takes (${parameterTypes}); give arguments or parameterHex.`);
    }
    if (parameter.length > MAX_PARAMETER_HEX) {
        throw new NodeQueryInputError(`The call's encoded arguments must be at most ${MAX_PARAMETER_HEX} hex characters.`);
    }
    return parameter;
}

/**
 * Convert every address inside one argument into the hex form the ABI coder
 * accepts, wherever the argument's ABI type says an address sits.
 *
 * The installed TronWeb converts base58 only for a top-level scalar `address`,
 * so a valid `address[]`, or a tuple holding an address, fails to encode before
 * the call ever reaches the node. Walking the type alongside the value keeps
 * the base58 addresses this service advertises working in those positions. A
 * value of any other type is returned untouched, so the coder stays the one
 * thing that decides whether a value fits its type.
 *
 * @param type - The argument's ABI type, which says where addresses sit inside the value.
 * @param value - The value as the caller gave it, with any addresses in base58 or hex.
 * @returns The value with its addresses rewritten as `0x` hex.
 */
function normalizeAbiAddresses(type: string, value: unknown): unknown {
    let normalized = value;
    const arrayStart = type.endsWith(']') ? type.lastIndexOf('[') : -1;
    if (arrayStart > 0) {
        const elementType = type.slice(0, arrayStart);
        normalized = Array.isArray(value) ? value.map(entry => normalizeAbiAddresses(elementType, entry)) : value;
    } else if (type.startsWith('(') && type.endsWith(')')) {
        const memberTypes = splitAbiTuple(type.slice(1, -1));
        normalized = Array.isArray(value) ? value.map((entry, index) => normalizeAbiAddresses(memberTypes[index] ?? '', entry)) : value;
    } else if (type === 'address') {
        normalized = `0x${toHexAddress(requireAddress(value, 'arguments[].value')).slice(2)}`;
    }
    return normalized;
}

/**
 * Check a list of ABI types.
 *
 * @param value - The list as given; undefined for none.
 * @param field - The field name, for the message.
 * @returns The types without spaces.
 */
function readAbiTypes(value: unknown, field: string): string[] {
    let types: string[] = [];
    if (value !== undefined) {
        const list = Array.isArray(value) ? value : null;
        types = (list ?? []).map(entry => (typeof entry === 'string' ? entry.replace(/\s+/g, '') : ''));
        if (!list || list.length > MAX_ABI_VALUES || types.some(type => !ABI_TYPE.test(type))) {
            throw new NodeQueryInputError(`${field} must be a list of at most ${MAX_ABI_VALUES} ABI types such as "uint256" or "address[]".`);
        }
    }
    return types;
}
