/**
 * Tests for the decoders behind `BlockchainNodeService`, which turn the
 * node's and the index's replies into the `INode*` domain types.
 *
 * The fixtures are trimmed copies of real TronGrid replies. They pin the
 * conversions a reader relies on (base58 addresses, exact integers, times as
 * dates), the java-tron rule that a field left out means its default, and the
 * facts each reply hides: an owner permission with no type, a stake entry
 * with no amount, a listing row with no permission id, a block beyond the
 * head arriving as `{}`, and a reverted call reported as `result: true`.
 */
import TronWeb from 'tronweb';
import { describe, expect, it, vi } from 'vitest';
import { toVerifiedBase58 } from '../../../lib/tron-address.js';
import { decodeAccountTransaction } from '../node/decodeAccountTransaction.js';
import { decodeContractCallResult } from '../node/decodeContractCallResult.js';
import { decodeContractEvent } from '../node/decodeContractEvent.js';
import { decodeIndexedInternalTransaction } from '../node/decodeIndexedInternalTransaction.js';
import { decodeNodeAccount } from '../node/decodeNodeAccount.js';
import { decodeNodeBlock } from '../node/decodeNodeBlock.js';
import { decodeNodeContract } from '../node/decodeNodeContract.js';
import { decodeNodeDelegation } from '../node/decodeNodeDelegation.js';
import { decodeOperations, decodePermission } from '../node/decodePermission.js';
import { decodeTokenTransfer } from '../node/decodeTokenTransfer.js';
import { describeAbiEntry } from '../node/tools/buildGetContractTool.js';

vi.mock('../../../lib/recoverTransactionSigners.js', () => ({
    recoverTransactionSigners: vi.fn(() => ['TSignerRecoveredFromSignature'])
}));

const USDT_HEX = '41a614f803b6fd780986a42c78ec9c7f77e6ded13c';
const USDT = toVerifiedBase58(USDT_HEX) as string;
const HOLDER = 'TMoRxdQEKXKPThrskk7sMwsHzej3WgnRC8';
const HOLDER_HEX = TronWeb.address.toHex(HOLDER);
const RECEIVER = 'TGNuLPkkgsf42xdRSXYpVSqUvtFT4HEupg';
const TX_ID = 'b'.repeat(64);

/** The default active permission's mask, from a real account: every type up to ClearABI except AccountPermissionUpdate. */
const DEFAULT_ACTIVE_MASK = '7fff1fc0033e0100000000000000000000000000000000000000000000000000';

/** A `/wallet/getaccount` reply with `visible` set, trimmed from a real delegating account. */
function accountReply(): Record<string, unknown> {
    return {
        address: HOLDER,
        balance: 1100000,
        votes: [{ vote_address: 'TJvaAeFb8Lykt9RQcVyyTFN2iDvGMuyD4M', vote_count: 60 }],
        create_time: 1568396892000,
        latest_opration_time: 1790849877000,
        latest_withdraw_time: 1785995004000,
        net_window_size: 28800000,
        net_window_optimized: true,
        account_resource: {
            latest_consume_time_for_energy: 1686133608000,
            energy_window_size: 28800000,
            delegated_frozenV2_balance_for_energy: 60000000,
            energy_window_optimized: true
        },
        owner_permission: { permission_name: 'owner', threshold: 1, keys: [{ address: HOLDER, weight: 1 }] },
        active_permission: [{
            type: 'Active',
            id: 2,
            permission_name: 'active',
            threshold: 1,
            operations: DEFAULT_ACTIVE_MASK,
            keys: [{ address: HOLDER, weight: 1 }]
        }],
        frozenV2: [{ amount: 5000000 }, { type: 'ENERGY' }, { type: 'TRON_POWER' }],
        unfrozenV2: [{ type: 'ENERGY', unfreeze_amount: 2000000, unfreeze_expire_time: 1790000000000 }],
        assetV2: [{ key: '1002000', value: '9223372036854775807' }],
        free_asset_net_usageV2: [{ key: '1005002', value: 12 }]
    };
}

/** A `/wallet/getaccountresource` reply for the same account. */
function resourceReply(): Record<string, unknown> {
    return {
        freeNetLimit: 600,
        assetNetUsed: [{ key: '1005002', value: 3 }],
        assetNetLimit: [{ key: '1005002', value: 80000 }],
        TotalNetLimit: 43200000000,
        TotalNetWeight: 26638620832,
        EnergyLimit: 581,
        TotalEnergyLimit: 180000000000,
        TotalEnergyWeight: 18572075396
    };
}

describe('decodeOperations', () => {
    it('lists the contract types a real default active permission allows', () => {
        const operations = decodeOperations(DEFAULT_ACTIVE_MASK);

        expect(operations).toHaveLength(30);
        expect(operations[0]).toBe('AccountCreateContract');
        expect(operations).toContain('TriggerSmartContract');
        expect(operations).toContain('ClearABIContract');
        expect(operations).not.toContain('AccountPermissionUpdateContract');
        expect(operations).not.toContain('DelegateResourceContract');
    });

    it('names a bit java-tron does not define by its number rather than dropping it', () => {
        // Byte 7, bit 4 is contract type 60.
        const mask = `${'00'.repeat(7)}10${'00'.repeat(24)}`;

        expect(decodeOperations(mask)).toEqual(['ContractType60']);
    });

    it('returns nothing for text that is not hex', () => {
        expect(decodeOperations('not-hex')).toEqual([]);
    });
});

describe('decodePermission', () => {
    it('fills the type and id java-tron leaves out of an owner permission', () => {
        const permission = decodePermission({ permission_name: 'owner', threshold: 1, keys: [{ address: HOLDER, weight: 1 }] }, { type: 'Owner', id: 0 });

        expect(permission).toEqual({
            type: 'Owner',
            id: 0,
            name: 'owner',
            threshold: 1,
            parentId: 0,
            keys: [{ address: HOLDER, weight: 1 }]
        });
    });
});

describe('decodeNodeAccount', () => {
    it('decodes balance, stake, delegation totals, votes, and permissions', () => {
        const account = decodeNodeAccount(accountReply(), resourceReply());

        expect(account.address).toBe(HOLDER);
        expect(account.type).toBe('Normal');
        expect(account.balanceSun).toBe(1100000);
        expect(account.createdAt).toEqual(new Date(1568396892000));
        expect(account.votes).toEqual([{ address: 'TJvaAeFb8Lykt9RQcVyyTFN2iDvGMuyD4M', count: 60 }]);
        // A stake entry with no type is bandwidth; one with no amount is 0.
        expect(account.stake.bandwidthSun).toBe(5000000);
        expect(account.stake.energySun).toBe(0);
        expect(account.stake.delegatedOut.energySun).toBe(60000000);
        expect(account.stake.pendingUnstakes).toEqual([{ resource: 'ENERGY', amountSun: 2000000, withdrawableAt: new Date(1790000000000) }]);
        expect(account.permissions.owner.type).toBe('Owner');
        expect(account.permissions.active[0].operations).toContain('TriggerSmartContract');
        expect(account.permissions.witness).toBeUndefined();
    });

    it('keeps a TRC-10 quantity above 2^53 exact', () => {
        const account = decodeNodeAccount(accountReply(), resourceReply());

        expect(account.trc10Balances).toEqual([{ tokenId: '1002000', amount: '9223372036854775807' }]);
    });

    it('joins resource limits, per-token bandwidth, and network totals from the two replies', () => {
        const { resources } = decodeNodeAccount(accountReply(), resourceReply());

        expect(resources.energy).toEqual({
            limit: 581,
            used: 0,
            latestConsumeAt: new Date(1686133608000),
            windowSize: 28800000,
            windowOptimized: true
        });
        expect(resources.bandwidth.freeLimit).toBe(600);
        expect(resources.trc10Bandwidth).toEqual([{ tokenId: '1005002', limit: 80000, used: 3, freeUsed: 12 }]);
        expect(resources.network.totalEnergyWeight).toBe(18572075396);
    });

    it('leaves out facts the node did not report instead of setting them undefined', () => {
        const account = decodeNodeAccount(accountReply(), resourceReply());

        expect('name' in account).toBe(false);
        expect('latestConsumeAt' in account).toBe(false);
        expect('expiresAt' in account.legacyStake.energy).toBe(false);
    });
});

describe('decodeNodeDelegation', () => {
    it('decodes a real delegation with no lock', () => {
        expect(decodeNodeDelegation({ from: HOLDER, to: RECEIVER, frozen_balance_for_energy: 60000000 })).toEqual({
            from: HOLDER,
            to: RECEIVER,
            energySun: 60000000,
            bandwidthSun: 0
        });
    });

    it('reports a lock time when the delegation was locked', () => {
        const delegation = decodeNodeDelegation({ from: HOLDER, to: RECEIVER, frozen_balance_for_bandwidth: 1, expire_time_for_bandwidth: 1790000000000 });

        expect(delegation.bandwidthLockedUntil).toEqual(new Date(1790000000000));
    });
});

describe('decodeAccountTransaction', () => {
    /** A listing row for a reward withdrawal with one nested internal transaction. */
    function row(): Record<string, unknown> {
        return {
            ret: [{ contractRet: 'SUCCESS', fee: 1100000 }],
            signature: ['ff'.repeat(65)],
            txID: TX_ID,
            net_usage: 0,
            net_fee: 100000,
            energy_usage: 0,
            blockNumber: 87606013,
            block_timestamp: 1793491476000,
            energy_fee: 0,
            energy_usage_total: 0,
            withdraw_amount: 4500000,
            raw_data: {
                contract: [{ parameter: { value: { owner_address: HOLDER_HEX } }, type: 'WithdrawBalanceContract' }],
                ref_block_bytes: 'c2e7',
                ref_block_hash: 'cd92d9f4b38829fe',
                expiration: 1793513066924,
                timestamp: 1793491466794
            },
            internal_transactions: [{
                internal_tx_id: 'c'.repeat(64),
                data: { note: 'call', rejected: false, call_value: { _: 1000 } },
                to_address: USDT_HEX,
                from_address: HOLDER_HEX
            }]
        };
    }

    it('decodes the signed fields, the receipt part, and nested internal transactions', () => {
        const transaction = decodeAccountTransaction(row());

        expect(transaction).not.toBeNull();
        expect(transaction?.type).toBe('WithdrawBalanceContract');
        expect(transaction?.from.address).toBe(HOLDER);
        expect(transaction?.timestamp).toEqual(new Date(1793491476000));
        expect(transaction?.feeSun).toBe(1100000);
        expect(transaction?.bandwidth).toEqual({ consumed: 0, feeSun: 100000 });
        expect(transaction?.receipt.withdrawAmountSun).toBe(4500000);
        expect(transaction?.signers).toEqual(['TSignerRecoveredFromSignature']);
        expect(transaction?.internalTransactions).toEqual([{
            txId: TX_ID,
            hash: 'c'.repeat(64),
            timestamp: new Date(1793491476000),
            from: HOLDER,
            to: USDT,
            note: 'call',
            rejected: false,
            values: [{ amount: '1000' }],
            unconfirmed: false
        }]);
    });

    it('does not claim the owner permission signed, because the row leaves the permission id out', () => {
        expect(decodeAccountTransaction(row())).not.toHaveProperty('permissionId');
    });

    it('returns null for a row with no contract', () => {
        expect(decodeAccountTransaction({ txID: TX_ID, raw_data: { contract: [] } })).toBeNull();
    });
});

describe('decodeIndexedInternalTransaction', () => {
    it('reads TRX under the _ key and a TRC-10 token under its id', () => {
        const internal = decodeIndexedInternalTransaction({
            tx_id: TX_ID,
            internal_tx_id: 'd'.repeat(64),
            block_timestamp: 1797750969000,
            from_address: USDT_HEX,
            to_address: HOLDER_HEX,
            data: { note: 'call', rejected: true, call_value: { _: '5', '1002000': '7' } },
            _unconfirmed: true
        });

        expect(internal.values).toEqual([{ amount: '5' }, { tokenId: '1002000', amount: '7' }]);
        expect(internal.rejected).toBe(true);
        expect(internal.unconfirmed).toBe(true);
        expect(internal.from).toBe(USDT);
    });
});

describe('decodeTokenTransfer', () => {
    it('decodes a real row, keeping the copycat token\'s self-reported metadata as data', () => {
        expect(decodeTokenTransfer({
            block_timestamp: 1702095132000,
            from: 'TTQ1u1srhfxjtJV3gvsu1AUFVxgTwukVip',
            to: HOLDER,
            token_info: { address: 'TDPcaFpLSTWtHeKtYBJY6aCZHTMKdpZ7hz', decimals: 8, name: 'TwukVip', symbol: 'TWUK' },
            transaction_id: TX_ID,
            type: 'Transfer',
            value: '88123456'
        })).toEqual({
            txId: TX_ID,
            timestamp: new Date(1702095132000),
            type: 'Transfer',
            from: 'TTQ1u1srhfxjtJV3gvsu1AUFVxgTwukVip',
            to: HOLDER,
            amount: '88123456',
            token: { address: 'TDPcaFpLSTWtHeKtYBJY6aCZHTMKdpZ7hz', symbol: 'TWUK', name: 'TwukVip', decimals: 8 },
            unconfirmed: false
        });
    });
});

describe('decodeContractEvent', () => {
    it('keeps the named arguments only and converts 0x address arguments to base58', () => {
        const event = decodeContractEvent({
            block_number: 89025357,
            block_timestamp: 1797750951000,
            caller_contract_address: USDT,
            contract_address: USDT,
            event_index: 0,
            event_name: 'Transfer',
            result: {
                0: `0x${USDT_HEX.slice(2)}`,
                1: `0x${HOLDER_HEX.slice(2)}`,
                2: '34528000000',
                from: `0x${USDT_HEX.slice(2)}`,
                to: `0x${HOLDER_HEX.slice(2)}`,
                value: '34528000000'
            },
            result_type: { from: 'address', to: 'address', value: 'uint256' },
            event: 'Transfer(address indexed from, address indexed to, uint256 value)',
            transaction_id: TX_ID,
            _unconfirmed: true
        });

        expect(event.fields).toEqual({ from: USDT, to: HOLDER, value: '34528000000' });
        expect(event.fieldTypes).toEqual({ from: 'address', to: 'address', value: 'uint256' });
        expect(event.signature).toBe('Transfer(address indexed from, address indexed to, uint256 value)');
        // The emitter ran its own code, so no separate caller contract is reported.
        expect(event).not.toHaveProperty('callerContractAddress');
        expect(event.unconfirmed).toBe(true);
    });
});

/** A transfer as a block carries it, with hex addresses and an amount that tells the transfers apart. */
function blockTransfer(index: number): Record<string, unknown> {
    return {
        txID: String(index).repeat(64),
        ret: [{ contractRet: 'SUCCESS' }],
        signature: ['ff'.repeat(65)],
        raw_data: {
            contract: [{
                type: 'TransferContract',
                Permission_id: 2,
                parameter: { value: { owner_address: HOLDER_HEX, to_address: USDT_HEX, amount: 1000 * index } }
            }],
            ref_block_bytes: '0001',
            ref_block_hash: '0123456789abcdef',
            timestamp: 1710640710000
        }
    };
}

describe('decodeNodeBlock', () => {
    /** A block with three transfers. */
    function block(): Record<string, unknown> {
        return {
            blockID: '00000000039387000'.padEnd(64, 'a'),
            block_header: {
                raw_data: {
                    timestamp: 1710640716000,
                    txTrieRoot: 'ab'.repeat(32),
                    parentHash: 'cd'.repeat(32),
                    number: 60000000,
                    witness_address: USDT_HEX,
                    version: 28
                },
                witness_signature: 'ef'.repeat(65)
            },
            transactions: [blockTransfer(1), blockTransfer(2), blockTransfer(3)]
        };
    }

    it('decodes the header and only the requested slice of transactions', () => {
        const decoded = decodeNodeBlock(block(), 1, 1);

        expect(decoded?.number).toBe(60000000);
        expect(decoded?.witnessAddress).toBe(USDT);
        expect(decoded?.transactionCount).toBe(3);
        expect(decoded?.transactionOffset).toBe(1);
        expect(decoded?.transactions).toHaveLength(1);
        expect(decoded?.transactions[0]).toMatchObject({
            txId: '2'.repeat(64),
            blockNumber: 60000000,
            timestamp: new Date(1710640716000),
            amountSun: 2000,
            permissionId: 2,
            to: { address: USDT }
        });
        expect(decoded?.transactions[0]).not.toHaveProperty('feeSun');
    });

    it('returns null for the empty reply a block beyond the head gets', () => {
        expect(decodeNodeBlock({}, 0, 20)).toBeNull();
    });
});

describe('decodeNodeContract', () => {
    it('decodes the settings, energy state, and ABI of a real contract', () => {
        const contract = decodeNodeContract({
            smart_contract: {
                abi: {
                    entrys: [
                        { constant: true, name: 'balanceOf', inputs: [{ name: 'who', type: 'address' }], outputs: [{ type: 'uint256' }], type: 'Function', stateMutability: 'View' },
                        { name: 'Transfer', inputs: [{ indexed: true, name: 'from', type: 'address' }, { name: 'value', type: 'uint256' }], type: 'Event' }
                    ]
                },
                bytecode: '6080',
                code_hash: '99bb',
                consume_user_resource_percent: 30,
                contract_address: USDT,
                name: 'TetherToken',
                origin_address: 'THPvaUhoh2Qn2y9THCZML3H815hhFhn5YC',
                origin_energy_limit: 10000000
            },
            contract_state: { energy_usage: 1796195927, energy_factor: 34000, update_cycle: 10428 },
            runtimecode: '6080aa'
        });

        expect(contract).toMatchObject({
            address: USDT,
            name: 'TetherToken',
            consumeUserResourcePercent: 30,
            runtimeCode: '6080aa',
            state: { energyUsage: 1796195927, energyFactor: 34000, updateCycle: 10428 }
        });
        expect(contract?.abi.map(describeAbiEntry)).toEqual([
            'function balanceOf(address who) view returns (uint256)',
            'event Transfer(address indexed from, uint256 value)'
        ]);
    });

    it('returns null when no contract is deployed at the address', () => {
        expect(decodeNodeContract({})).toBeNull();
    });
});

describe('decodeContractCallResult', () => {
    it('decodes a successful call by the requested output types', () => {
        const data = TronWeb.utils.abi.encodeParams(['uint256', 'address'], ['99999999999999999999', USDT]).slice(2);

        const call = decodeContractCallResult({
            result: { result: true },
            constant_result: [data],
            energy_used: 400,
            transaction: { ret: [{}], txID: TX_ID }
        }, ['uint256', 'address']);

        expect(call.success).toBe(true);
        expect(call.message).toBeNull();
        expect(call.decoded).toEqual(['99999999999999999999', USDT]);
        expect(call.energyUsed).toBe(400);
    });

    it('reports a revert the node marks result: true, with the contract\'s reason', () => {
        const reason = `08c379a0${TronWeb.utils.abi.encodeParams(['string'], ['Not enough']).slice(2)}`;

        const call = decodeContractCallResult({
            result: { result: true, message: 'REVERT opcode executed' },
            constant_result: [reason],
            energy_used: 8624,
            energy_penalty: 6640,
            transaction: { ret: [{ ret: 'FAILED' }] }
        }, ['bool']);

        expect(call.success).toBe(false);
        expect(call.message).toBe('REVERT opcode executed: Not enough');
        expect(call.decoded).toBeNull();
        expect(call.energyPenalty).toBe(6640);
    });

    it('renders each tuple member by its own type, so an address inside a tuple is base58', () => {
        const types = ['(address,uint256)', 'address[]'];
        const data = TronWeb.utils.abi.encodeParams(types, [[`0x${USDT_HEX.slice(2)}`, '7'], [`0x${HOLDER_HEX.slice(2)}`]]).slice(2);

        const call = decodeContractCallResult({
            result: { result: true },
            constant_result: [data],
            transaction: { ret: [{}], txID: TX_ID }
        }, types);

        expect(call.decoded).toEqual([JSON.stringify([USDT, '7']), JSON.stringify([HOLDER])]);
    });

    it('treats a FAILED transaction result as failure even with no message', () => {
        const call = decodeContractCallResult({ result: { result: true }, constant_result: [''], transaction: { ret: [{ ret: 'FAILED' }] } }, []);

        expect(call.success).toBe(false);
        expect(call.message).toBe('The call failed and the node gave no reason.');
    });
});
