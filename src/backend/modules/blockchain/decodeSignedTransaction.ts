/**
 * @fileoverview Decodes the signed half of a TRON transaction: what the signer wrote.
 *
 * A signed transaction reaches the platform from three places: a single
 * transaction lookup, a block, and an account's history listing. Each adds its
 * own block, time, and receipt fields, but the signed fields are the same in
 * all three, so they are decoded here once.
 *
 * - The first contract in `raw_data.contract` is the transaction's; TRON transactions carry exactly one.
 * - The input must be read without `visible`, so its addresses are hex, which the summary helpers shared with block sync expect. They become base58 here.
 * - The signer is recovered from the transaction id and each signature, so no raw bytes are needed.
 */
import type { IBlockTransaction, ISignedTransaction } from '@/types';
import { recoverTransactionSigners } from '../../lib/recoverTransactionSigners.js';
import { stringifyIntegers } from '../../lib/stringifyIntegers.js';
import { toVerifiedBase58 } from '../../lib/tron-address.js';
import { protoDecimal, protoNumber, protoTime } from './protobufValues.js';
import { TronGridClient, type TronGridTransaction } from './tron-grid.client.js';
import { describeContract, normalizeContractType, resolveAmounts, resolveOwnerAddress, resolveRecipient } from './transaction-parse.js';

/** A TRON address in hex: `41` followed by 40 hex characters. */
const HEX_ADDRESS = /^41[0-9a-fA-F]{40}$/;

/**
 * The summary fields the signed transaction alone can fill, plus every signed
 * field. Block number, time, fee, and resources come from wherever the
 * transaction was read, so the caller adds them.
 */
export type ISignedTransactionDecoded = Omit<IBlockTransaction, 'blockNumber' | 'timestamp'> & ISignedTransaction;

/**
 * Decode a signed transaction.
 *
 * @param rawTx - The transaction as the node or index returned it.
 * @returns The decoded fields, or null when the transaction carries no contract
 *   and so describes nothing. `status` is the result the transaction itself
 *   records, or `UNKNOWN` when it records none.
 */
export function decodeSignedTransaction(rawTx: TronGridTransaction): ISignedTransactionDecoded | null {
    const rawData = rawTx.raw_data;
    const contract = rawData?.contract?.[0];
    let decoded: ISignedTransactionDecoded | null = null;

    if (contract) {
        const contractType = normalizeContractType(contract.type);
        const value = (contract.parameter?.value ?? {}) as Record<string, unknown>;
        const signatures = Array.isArray(rawTx.signature) ? rawTx.signature : [];
        const ownerAddress = resolveOwnerAddress(value);
        const { rawAmountSun } = resolveAmounts(contractType, value);
        const isContractCall = contractType === 'TriggerSmartContract' || contractType === 'CreateSmartContract';
        const expiration = protoTime(rawData.expiration);

        decoded = {
            txId: rawTx.txID,
            type: contractType,
            status: rawTx.ret?.[0]?.contractRet || 'UNKNOWN',
            from: { address: ownerAddress },
            to: { address: resolveRecipient(contractType, value, ownerAddress) },
            memo: TronGridClient.decodeMemo(rawData.data),
            ...(rawAmountSun > 0 ? { amountSun: rawAmountSun } : {}),
            ...(isContractCall ? { contract: describeContract(contractType, value) } : {}),
            parameters: toReadableParameters(value),
            permissionId: protoNumber(contract.Permission_id),
            signatures,
            signers: signatures.length > 0 ? recoverTransactionSigners(rawTx.txID, signatures) : [],
            ...(rawData.fee_limit !== undefined ? { feeLimitSun: protoNumber(rawData.fee_limit) } : {}),
            ...(expiration ? { expiration } : {}),
            ...(rawData.timestamp !== undefined ? { signerTimestampMs: protoDecimal(rawData.timestamp) } : {}),
            refBlockBytes: rawData.ref_block_bytes ?? '',
            refBlockHash: rawData.ref_block_hash ?? '',
            ...(rawData.ref_block_num !== undefined ? { refBlockNum: protoDecimal(rawData.ref_block_num) } : {}),
            contractCount: rawData.contract.length
        };
    }

    return decoded;
}

/**
 * Turn a contract's parameter fields into a form a reader can use: every
 * integer a decimal string, so an int64 above 2^53 stays exact, and every
 * address base58, at any depth, so a permission update's key list is readable
 * too. Other byte fields stay hex.
 *
 * @param value - The raw parameter fields.
 * @returns A converted copy; the input is not modified.
 */
export function toReadableParameters(value: Record<string, unknown>): Record<string, unknown> {
    return convertAddresses(stringifyIntegers(value), '') as Record<string, unknown>;
}

/**
 * Convert the address fields in a parsed parameter to base58.
 *
 * A field is converted only when its name marks it as an address: `address`
 * itself, as in a permission key, or a name ending in `_address`, which every
 * other address field in java-tron's contracts uses. Matching on the value
 * alone would also convert call data or other bytes that happen to be 21 bytes
 * starting with `0x41`. A value that does not convert is left as it was.
 *
 * @param value - Part of the parsed parameter.
 * @param key - The field name the value sits under; a list passes its own name to its entries.
 * @returns A converted copy.
 */
function convertAddresses(value: unknown, key: string): unknown {
    let result: unknown = value;
    if (typeof value === 'string' && (key === 'address' || key.endsWith('_address')) && HEX_ADDRESS.test(value)) {
        result = toVerifiedBase58(value) ?? value;
    } else if (Array.isArray(value)) {
        result = value.map(item => convertAddresses(item, key));
    } else if (value !== null && typeof value === 'object') {
        result = Object.fromEntries(
            Object.entries(value as Record<string, unknown>).map(([name, entry]) => [name, convertAddresses(entry, name)])
        );
    }
    return result;
}
