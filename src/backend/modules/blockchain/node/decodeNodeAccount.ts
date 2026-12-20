/**
 * @fileoverview Decodes an account from the node's two account replies.
 *
 * - `/wallet/getaccount` is java-tron's `Account` message: balance, stake, votes, permissions, TRC-10 balances, times.
 * - `/wallet/getaccountresource` adds the resource limits, use, and the network totals the limits are computed from.
 * - Both are read with `visible` set, so addresses are base58 and the account's name and id are text.
 * - A Stake 2.0 stake entry without a `type` is bandwidth, the enum's default; one without `amount` is 0.
 * - Energy delegation and Stake 1.0 energy fields sit under `account_resource`; the bandwidth ones sit at the top level.
 */
import type { INodeAccount } from '@/types';
import { protoAddress, protoDecimal, protoList, protoNumber, protoRecord, protoText, protoTime } from '../protobufValues.js';
import { decodePermission } from './decodePermission.js';
import { optionalField as optional } from './optionalField.js';

/**
 * Decode an account.
 *
 * @param account - The `/wallet/getaccount` reply, which must name an address.
 * @param resource - The `/wallet/getaccountresource` reply for the same address.
 * @returns The account.
 */
export function decodeNodeAccount(account: Record<string, unknown>, resource: Record<string, unknown>): INodeAccount {
    const address = protoAddress(account.address);
    const accountResource = protoRecord(account.account_resource);
    const frozenV2 = protoList(account.frozenV2);
    const issuedId = protoText(account.asset_issued_ID);
    const issuedName = protoText(account.asset_issued_name);
    const codeHash = protoText(account.codeHash);
    const witness = account.witness_permission;

    return {
        address,
        type: protoText(account.type) ?? 'Normal',
        ...optional('name', protoText(account.account_name)),
        ...optional('accountId', protoText(account.account_id)),
        balanceSun: protoNumber(account.balance),
        ...optional('createdAt', protoTime(account.create_time)),
        ...optional('latestOperationAt', protoTime(account.latest_opration_time)),
        ...optional('latestConsumeAt', protoTime(account.latest_consume_time)),
        ...optional('latestConsumeFreeAt', protoTime(account.latest_consume_free_time)),
        ...optional('latestWithdrawAt', protoTime(account.latest_withdraw_time)),
        allowanceSun: protoNumber(account.allowance),
        isWitness: account.is_witness === true,
        isCommittee: account.is_committee === true,
        votes: protoList(account.votes).map(vote => ({ address: protoAddress(vote.vote_address), count: protoNumber(vote.vote_count) })),
        trc10Balances: protoList(account.assetV2).map(entry => ({ tokenId: String(entry.key ?? ''), amount: protoDecimal(entry.value) })),
        ...optional('issuedTrc10Id', issuedId),
        ...optional('issuedTrc10Name', issuedName),
        ...optional('codeHash', codeHash),
        stake: {
            energySun: sumStake(frozenV2, 'ENERGY'),
            bandwidthSun: sumStake(frozenV2, 'BANDWIDTH'),
            tronPowerSun: sumStake(frozenV2, 'TRON_POWER'),
            pendingUnstakes: protoList(account.unfrozenV2).map(entry => ({
                resource: protoText(entry.type) ?? 'BANDWIDTH',
                amountSun: protoNumber(entry.unfreeze_amount),
                withdrawableAt: new Date(protoNumber(entry.unfreeze_expire_time))
            })),
            delegatedOut: {
                energySun: protoNumber(accountResource.delegated_frozenV2_balance_for_energy),
                bandwidthSun: protoNumber(account.delegated_frozenV2_balance_for_bandwidth)
            },
            receivedIn: {
                energySun: protoNumber(accountResource.acquired_delegated_frozenV2_balance_for_energy),
                bandwidthSun: protoNumber(account.acquired_delegated_frozenV2_balance_for_bandwidth)
            }
        },
        legacyStake: {
            bandwidth: protoList(account.frozen).map(toFrozenAmount),
            energy: toFrozenAmount(protoRecord(accountResource.frozen_balance_for_energy)),
            tronPower: toFrozenAmount(protoRecord(account.tron_power)),
            oldTronPower: protoNumber(account.old_tron_power),
            delegatedOut: {
                energySun: protoNumber(accountResource.delegated_frozen_balance_for_energy),
                bandwidthSun: protoNumber(account.delegated_frozen_balance_for_bandwidth)
            },
            receivedIn: {
                energySun: protoNumber(accountResource.acquired_delegated_frozen_balance_for_energy),
                bandwidthSun: protoNumber(account.acquired_delegated_frozen_balance_for_bandwidth)
            },
            frozenSupply: protoList(account.frozen_supply).map(entry => ({
                amount: protoDecimal(entry.frozen_balance),
                ...optional('expiresAt', protoTime(entry.expire_time))
            }))
        },
        permissions: {
            owner: account.owner_permission === undefined
                ? { type: 'Owner', id: 0, name: 'owner', threshold: 1, parentId: 0, keys: [{ address, weight: 1 }] }
                : decodePermission(account.owner_permission, { type: 'Owner', id: 0 }),
            ...(witness === undefined ? {} : { witness: decodePermission(witness, { type: 'Witness', id: 1 }) }),
            active: protoList(account.active_permission).map(entry => decodePermission(entry, { type: 'Active', id: 2 }))
        },
        resources: {
            energy: {
                limit: protoNumber(resource.EnergyLimit),
                used: protoNumber(resource.EnergyUsed),
                ...optional('latestConsumeAt', protoTime(accountResource.latest_consume_time_for_energy)),
                windowSize: protoNumber(accountResource.energy_window_size),
                windowOptimized: accountResource.energy_window_optimized === true
            },
            bandwidth: {
                freeLimit: protoNumber(resource.freeNetLimit),
                freeUsed: protoNumber(resource.freeNetUsed),
                stakedLimit: protoNumber(resource.NetLimit),
                stakedUsed: protoNumber(resource.NetUsed),
                windowSize: protoNumber(account.net_window_size),
                windowOptimized: account.net_window_optimized === true
            },
            tronPower: { limit: protoNumber(resource.tronPowerLimit), used: protoNumber(resource.tronPowerUsed) },
            storage: { limit: protoNumber(resource.storageLimit), used: protoNumber(resource.storageUsed) },
            trc10Bandwidth: decodeTrc10Bandwidth(resource, account),
            network: {
                totalEnergyLimit: protoNumber(resource.TotalEnergyLimit),
                totalEnergyWeight: protoNumber(resource.TotalEnergyWeight),
                totalBandwidthLimit: protoNumber(resource.TotalNetLimit),
                totalBandwidthWeight: protoNumber(resource.TotalNetWeight),
                totalTronPowerWeight: protoNumber(resource.TotalTronPowerWeight)
            }
        }
    };
}

/**
 * Total the Stake 2.0 entries for one resource. java-tron keeps one entry per
 * resource, but totalling keeps the figure right if it ever splits one.
 *
 * @param entries - The `frozenV2` list.
 * @param type - `ENERGY`, `BANDWIDTH`, or `TRON_POWER`.
 * @returns The staked TRX, in sun.
 */
function sumStake(entries: Array<Record<string, unknown>>, type: string): number {
    return entries
        .filter(entry => (protoText(entry.type) ?? 'BANDWIDTH') === type)
        .reduce((total, entry) => total + protoNumber(entry.amount), 0);
}

/** Read a Stake 1.0 frozen balance and its unlock time. */
function toFrozenAmount(entry: Record<string, unknown>): { amountSun: number; expiresAt?: Date } {
    return { amountSun: protoNumber(entry.frozen_balance), ...optional('expiresAt', protoTime(entry.expire_time)) };
}

/**
 * Join the per-token bandwidth limits, staked use, and free use into one row
 * per TRC-10 token. The three arrive as separate `{key, value}` lists, two in
 * the resource reply and the free use in the account reply.
 *
 * @param resource - The account resource reply.
 * @param account - The account reply.
 * @returns One row per token that appears in any of the lists.
 */
function decodeTrc10Bandwidth(
    resource: Record<string, unknown>,
    account: Record<string, unknown>
): INodeAccount['resources']['trc10Bandwidth'] {
    const rows = new Map<string, { tokenId: string; limit: number; used: number; freeUsed: number }>();
    const lists: Array<[unknown, 'limit' | 'used' | 'freeUsed']> = [
        [resource.assetNetLimit, 'limit'],
        [resource.assetNetUsed, 'used'],
        [account.free_asset_net_usageV2, 'freeUsed']
    ];

    for (const [list, field] of lists) {
        for (const entry of protoList(list)) {
            const tokenId = String(entry.key ?? '');
            const row = rows.get(tokenId) ?? { tokenId, limit: 0, used: 0, freeUsed: 0 };
            row[field] = protoNumber(entry.value);
            rows.set(tokenId, row);
        }
    }

    return [...rows.values()];
}
