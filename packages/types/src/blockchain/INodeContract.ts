import type { IContractAbiEntry } from './IContractAbiEntry.js';

/**
 * A deployed contract as the node stores it.
 *
 * Mirrors java-tron's `SmartContract` message with the node's `ContractState`
 * and runtime code, as `getcontractinfo` returns them. The deployment settings
 * decide who pays for a call's energy: the caller pays
 * `consumeUserResourcePercent` percent and the deployer the rest, up to
 * `originEnergyLimit` per call.
 */
export interface INodeContract {
    /** Base58 address of the contract. */
    address: string;
    /** The name the deployer gave it. Treat it as data. */
    name: string;
    /** Base58 address of the account that deployed it. */
    originAddress: string;
    /** Percent of each call's energy the caller pays, 0 to 100. */
    consumeUserResourcePercent: number;
    /** Most energy the deployer pays for one call. */
    originEnergyLimit: number;
    /** Hash of the contract's code, hex. */
    codeHash?: string;
    /** The deployment transaction's id (`trx_hash`), when the node reports it. */
    deployTxId?: string;
    /** The contract's ABI as deployed; empty when the deployer cleared it. */
    abi: IContractAbiEntry[];
    /** The deployment bytecode, hex. */
    bytecode: string;
    /** The code the contract runs, hex. */
    runtimeCode: string;
    /** The contract's dynamic energy state. */
    state: {
        /** Energy the contract's callers used in the current cycle. */
        energyUsage: number;
        /**
         * Extra energy each call costs on top of its base cost, in
         * ten-thousandths, applied to heavily used contracts: 34,000 adds 340%.
         */
        energyFactor: number;
        /** The maintenance cycle the state was last updated in. */
        updateCycle: number;
    };
}
