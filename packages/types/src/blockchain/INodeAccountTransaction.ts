import type { IBlockTransaction } from './IBlockTransaction.js';
import type { INodeInternalTransaction } from './INodeInternalTransaction.js';
import type { ISignedTransaction } from './ISignedTransaction.js';

/**
 * One transaction listed in an account's history.
 *
 * An account's history index returns each transaction with its signed fields
 * and the part of its receipt that covers fees and resources. It leaves the
 * permission id out of the contract, so `permissionId` is not here; read the
 * transaction by id when it matters. Event logs and the rest of the receipt
 * are not in the listing either, for the same reason.
 */
export interface INodeAccountTransaction extends IBlockTransaction, Omit<ISignedTransaction, 'permissionId'> {
    /** The receipt fields the listing carries. */
    receipt: {
        /** All energy the transaction used. */
        energyTotal: number;
        /** Energy drawn from the sender's own staked energy. */
        energyFromCallerResources: number;
        /** TRX burned for energy, in sun. */
        energyFeeSun: number;
        /** Bandwidth points used. */
        bandwidthUsed: number;
        /** TRX burned for bandwidth, in sun. */
        bandwidthFeeSun: number;
        /** Rewards withdrawn, in sun, for a reward withdrawal. */
        withdrawAmountSun: number;
        /** TRX released, in sun, for a Stake 1.0 unfreeze. */
        unfreezeAmountSun: number;
        /** Expired unstaked TRX withdrawn, in sun. */
        withdrawExpireAmountSun: number;
    };
    /** Internal transactions of this transaction that touched the account. */
    internalTransactions: INodeInternalTransaction[];
    /** True when the index had not yet seen the block confirmed. */
    unconfirmed: boolean;
}
