import type { INodeAccountPermission } from './INodeAccountPermission.js';

/**
 * Everything a TRON node holds about an account now.
 *
 * Mirrors java-tron's `Account` protobuf message together with the node's
 * `AccountResourceMessage`, which adds the account's resource limits and the
 * network totals they are computed from. Both describe the account at the
 * moment of the read, so two reads can differ. java-tron leaves a field out at
 * its default value, which is why amounts here are 0 rather than absent. No
 * figure here is converted: the network totals are reported as the node gives
 * them, and converting stake to energy belongs to `IChainParametersService`.
 *
 * Amounts in sun are numbers, because no TRX amount reaches 2^53 sun. TRC-10
 * quantities are decimal strings, because they can. Times are `Date`s.
 */
export interface INodeAccount {
    /** Base58 address. */
    address: string;
    /** `Normal`, `AssetIssue`, or `Contract`. */
    type: string;
    /** The account's name (`account_name`), set by its holder. Treat it as data. */
    name?: string;
    /** The account's id (`account_id`), set by its holder. Treat it as data. */
    accountId?: string;
    /** TRX balance, in sun, not counting stake. */
    balanceSun: number;
    /** When the account was activated (`create_time`). */
    createdAt?: Date;
    /** When the account last signed a transaction (`latest_opration_time`, java-tron's spelling). */
    latestOperationAt?: Date;
    /** When the account last used staked bandwidth (`latest_consume_time`). */
    latestConsumeAt?: Date;
    /** When the account last used free bandwidth (`latest_consume_free_time`). */
    latestConsumeFreeAt?: Date;
    /** When the account last withdrew rewards (`latest_withdraw_time`). */
    latestWithdrawAt?: Date;
    /** Super Representative rewards credited and not yet withdrawn, in sun (`allowance`). */
    allowanceSun: number;
    /** True when the account is a Super Representative candidate. */
    isWitness: boolean;
    /** True when the account is a committee member. */
    isCommittee: boolean;
    /** Current votes, each a candidate's base58 address and the vote count. */
    votes: Array<{ address: string; count: number }>;
    /** TRC-10 balances (`assetV2`), each a token id and the quantity in base units. */
    trc10Balances: Array<{ tokenId: string; amount: string }>;
    /** TRC-10 token this account issued (`asset_issued_ID`). */
    issuedTrc10Id?: string;
    /** Name of the TRC-10 token this account issued (`asset_issued_name`). */
    issuedTrc10Name?: string;
    /** Code hash of a contract account (`codeHash`), hex. */
    codeHash?: string;
    /** Stake 2.0, the current staking system. */
    stake: {
        /** TRX staked for energy, in sun, not counting what is delegated out. */
        energySun: number;
        /** TRX staked for bandwidth, in sun, not counting what is delegated out. */
        bandwidthSun: number;
        /** TRX staked for TRON Power only, in sun. */
        tronPowerSun: number;
        /** Unstakes waiting out their lock, each with its resource, amount, and the time it can be withdrawn. */
        pendingUnstakes: Array<{ resource: string; amountSun: number; withdrawableAt: Date }>;
        /** This account's own stake it delegated to others, in sun. Still counts as its stake. */
        delegatedOut: { energySun: number; bandwidthSun: number };
        /** Stake other accounts delegated to this one, in sun. */
        receivedIn: { energySun: number; bandwidthSun: number };
    };
    /** Stake 1.0, the earlier system, which still holds balances staked before Stake 2.0. */
    legacyStake: {
        /** TRX frozen for bandwidth, each amount in sun with the time it unlocks (`frozen`). */
        bandwidth: Array<{ amountSun: number; expiresAt?: Date }>;
        /** TRX frozen for energy, in sun, with the time it unlocks. */
        energy: { amountSun: number; expiresAt?: Date };
        /** TRX frozen for TRON Power, in sun, with the time it unlocks (`tron_power`). */
        tronPower: { amountSun: number; expiresAt?: Date };
        /** TRON Power from before the separate TRON Power stake (`old_tron_power`). */
        oldTronPower: number;
        /** Stake 1.0 delegated out, in sun. */
        delegatedOut: { energySun: number; bandwidthSun: number };
        /** Stake 1.0 received from other accounts, in sun. */
        receivedIn: { energySun: number; bandwidthSun: number };
        /** TRC-10 tokens frozen by their issuer (`frozen_supply`), each amount in base units with its unlock time. */
        frozenSupply: Array<{ amount: string; expiresAt?: Date }>;
    };
    /** The owner, witness, and active permissions. */
    permissions: {
        owner: INodeAccountPermission;
        witness?: INodeAccountPermission;
        active: INodeAccountPermission[];
    };
    /** Resource limits and use, from the node's account resource reply and the account record. */
    resources: {
        energy: {
            /** Energy available per day from stake held or received. */
            limit: number;
            /** Energy used in the current window. */
            used: number;
            /** When the account last used energy. */
            latestConsumeAt?: Date;
            /** java-tron's recovery window for energy, as stored. */
            windowSize: number;
            /** True when `windowSize` is stored in java-tron's optimized form. */
            windowOptimized: boolean;
        };
        bandwidth: {
            /** Free bandwidth available per day. */
            freeLimit: number;
            /** Free bandwidth used in the current window. */
            freeUsed: number;
            /** Bandwidth available per day from stake held or received. */
            stakedLimit: number;
            /** Staked bandwidth used in the current window. */
            stakedUsed: number;
            /** java-tron's recovery window for bandwidth, as stored. */
            windowSize: number;
            /** True when `windowSize` is stored in java-tron's optimized form. */
            windowOptimized: boolean;
        };
        /** TRON Power, the voting weight stake gives. */
        tronPower: { limit: number; used: number };
        /** Contract storage, a resource java-tron still reports. */
        storage: { limit: number; used: number };
        /** Bandwidth for transferring each TRC-10 token, by token id. */
        trc10Bandwidth: Array<{ tokenId: string; limit: number; used: number; freeUsed: number }>;
        /** The network totals every account's limit is computed from, as the node reports them. */
        network: {
            totalEnergyLimit: number;
            totalEnergyWeight: number;
            totalBandwidthLimit: number;
            totalBandwidthWeight: number;
            totalTronPowerWeight: number;
        };
    };
}
