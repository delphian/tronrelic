/**
 * @fileoverview Decodes a deployed contract from `/wallet/getcontractinfo`.
 *
 * - The reply holds `smart_contract` (java-tron's `SmartContract`), `contract_state`, and `runtimecode`, so one request covers `getcontract` too.
 * - Read with `visible` set, so addresses are base58, the name is text, and ABI enums are names such as `Function`.
 * - A contract that does not exist arrives as `{}`; one whose deployer cleared its ABI arrives with no `abi`.
 */
import type { IContractAbiEntry, INodeContract } from '@/types';
import { protoAddress, protoList, protoNumber, protoRecord, protoText } from '../protobufValues.js';
import { optionalField } from './optionalField.js';

/**
 * Decode a contract.
 *
 * @param raw - The reply.
 * @returns The contract, or null when the reply describes none.
 */
export function decodeNodeContract(raw: Record<string, unknown>): INodeContract | null {
    const contract = protoRecord(raw.smart_contract);
    const state = protoRecord(raw.contract_state);
    const address = protoAddress(contract.contract_address);
    let decoded: INodeContract | null = null;

    if (address) {
        decoded = {
            address,
            name: protoText(contract.name) ?? '',
            originAddress: protoAddress(contract.origin_address),
            consumeUserResourcePercent: protoNumber(contract.consume_user_resource_percent),
            originEnergyLimit: protoNumber(contract.origin_energy_limit),
            ...optionalField('codeHash', protoText(contract.code_hash)),
            ...optionalField('deployTxId', protoText(contract.trx_hash)),
            abi: protoList(protoRecord(contract.abi).entrys).map(decodeAbiEntry),
            bytecode: protoText(contract.bytecode) ?? '',
            runtimeCode: protoText(raw.runtimecode) ?? '',
            state: {
                energyUsage: protoNumber(state.energy_usage),
                energyFactor: protoNumber(state.energy_factor),
                updateCycle: protoNumber(state.update_cycle)
            }
        };
    }

    return decoded;
}

/** Decode one ABI entry, filling the flags java-tron leaves out at false. */
function decodeAbiEntry(entry: Record<string, unknown>): IContractAbiEntry {
    return {
        type: protoText(entry.type) ?? 'Function',
        ...optionalField('name', protoText(entry.name)),
        ...optionalField('stateMutability', protoText(entry.stateMutability)),
        constant: entry.constant === true,
        payable: entry.payable === true,
        anonymous: entry.anonymous === true,
        inputs: protoList(entry.inputs).map(input => ({
            name: protoText(input.name) ?? '',
            type: protoText(input.type) ?? '',
            indexed: input.indexed === true
        })),
        outputs: protoList(entry.outputs).map(output => ({
            name: protoText(output.name) ?? '',
            type: protoText(output.type) ?? ''
        }))
    };
}
