/**
 * Tests for buildTransactionDetail, which decodes TronGrid's two replies for a
 * transaction into `ITransactionDetail`.
 *
 * The cache keeps the replies and decodes them on every read, so these tests
 * are what stands between a stored transaction and a field silently going
 * missing. They pin that every part of both replies reaches the detail: the
 * signed fields, the whole receipt, every internal transaction including the
 * ones that moved nothing, and every event log. They also pin the two
 * conversions a reader relies on, base58 addresses and exact integers, and the
 * rule that only fields named as addresses are converted.
 */
import { describe, it, expect, vi } from 'vitest';
import { buildTransactionDetail } from '../buildTransactionDetail.js';
import { TRANSFER_EVENT_TOPIC } from '../contract-events.js';
import type { TronGridTransaction, TronGridTransactionInfo } from '../tron-grid.client.js';
import { toVerifiedBase58 } from '../../../lib/tron-address.js';

vi.mock('../../../lib/recoverTransactionSigners.js', () => ({
    recoverTransactionSigners: vi.fn(() => ['TSignerRecoveredFromSignature'])
}));

const TX_ID = 'a'.repeat(64);
const HEX_ADDRESS = '41a614f803b6fd780986a42c78ec9c7f77e6ded13c';
const BASE58_ADDRESS = toVerifiedBase58(HEX_ADDRESS) as string;
/** The same address as an event log and a topic word carry it: no `41` prefix. */
const LOG_ADDRESS = HEX_ADDRESS.slice(2);
const ADDRESS_WORD = `${'0'.repeat(24)}${LOG_ADDRESS}`;

/** Encode text the way java-tron stores memos, notes, and messages. */
function hex(text: string): string {
    return Buffer.from(text, 'utf8').toString('hex');
}

/** Build a signed contract call with the fields a signer can set. */
function rawCall(): TronGridTransaction {
    return {
        txID: TX_ID,
        raw_data: {
            timestamp: '9223372036854775807',
            expiration: 1_700_000_060_000,
            ref_block_bytes: 'abcd',
            ref_block_hash: '0123456789abcdef',
            fee_limit: 100_000_000,
            data: hex('hello'),
            contract: [{
                type: 'TriggerSmartContract',
                Permission_id: 2,
                parameter: {
                    value: {
                        owner_address: HEX_ADDRESS,
                        contract_address: HEX_ADDRESS,
                        // Call data that happens to look like an address must stay hex.
                        data: HEX_ADDRESS,
                        call_value: 0
                    }
                }
            }]
        },
        signature: ['ff'.repeat(65)],
        ret: [{ contractRet: 'REVERT', fee: 0 }]
    } as TronGridTransaction;
}

/** Build a receipt that sets every field the decoder maps. */
function fullReceipt(): TronGridTransactionInfo {
    return {
        id: TX_ID,
        fee: 4_000_000,
        blockNumber: 70_000_000,
        blockTimeStamp: 1_700_000_003_000,
        receipt: {
            energy_usage: 10_000,
            origin_energy_usage: 5_000,
            energy_usage_total: 40_000,
            energy_penalty_total: 2_000,
            energy_fee: 3_500_000,
            net_usage: 345,
            net_fee: 0,
            result: 'REVERT'
        },
        contractResult: ['08c379a0'],
        contract_address: HEX_ADDRESS,
        result: 'FAILED',
        resMessage: hex('boom'),
        packingFee: 1_000,
        withdraw_amount: 7,
        unfreeze_amount: 8,
        withdraw_expire_amount: 9,
        cancel_unfreezeV2_amount: [{ key: 'ENERGY', value: 1_000 }],
        exchange_id: 3,
        exchange_received_amount: '9007199254740993',
        log: [{ address: LOG_ADDRESS, topics: [TRANSFER_EVENT_TOPIC, ADDRESS_WORD, ADDRESS_WORD], data: (5).toString(16).padStart(64, '0') }],
        internal_transactions: [
            { hash: 'h1', caller_address: HEX_ADDRESS, transferTo_address: HEX_ADDRESS, callValueInfo: [{}], note: hex('call'), rejected: false },
            { hash: 'h2', caller_address: HEX_ADDRESS, transferTo_address: HEX_ADDRESS, callValueInfo: [{ callValue: 25, tokenId: '1002000' }], note: hex('call'), rejected: true }
        ]
    } as TronGridTransactionInfo;
}

describe('buildTransactionDetail', () => {
    it('keeps every signed field and converts the parameter for reading', () => {
        const detail = buildTransactionDetail(rawCall(), fullReceipt());

        expect(detail).toMatchObject({
            txId: TX_ID,
            type: 'TriggerSmartContract',
            status: 'REVERT',
            blockNumber: 70_000_000,
            memo: 'hello',
            permissionId: 2,
            signatures: ['ff'.repeat(65)],
            signers: ['TSignerRecoveredFromSignature'],
            feeLimitSun: 100_000_000,
            signerTimestampMs: '9223372036854775807',
            refBlockBytes: 'abcd',
            refBlockHash: '0123456789abcdef',
            contractCount: 1
        });
        expect(detail?.expiration).toEqual(new Date(1_700_000_060_000));
        expect(detail?.parameters).toEqual({
            owner_address: BASE58_ADDRESS,
            contract_address: BASE58_ADDRESS,
            data: HEX_ADDRESS,
            call_value: '0'
        });
    });

    it('converts address fields nested inside a parameter, such as permission keys', () => {
        const rawTx = rawCall();
        rawTx.raw_data.contract[0] = {
            type: 'AccountPermissionUpdateContract',
            parameter: { value: { owner_address: HEX_ADDRESS, actives: [{ threshold: 1, keys: [{ address: HEX_ADDRESS, weight: 1 }] }] } }
        };

        const detail = buildTransactionDetail(rawTx, fullReceipt());

        expect(detail?.parameters).toEqual({
            owner_address: BASE58_ADDRESS,
            actives: [{ threshold: '1', keys: [{ address: BASE58_ADDRESS, weight: '1' }] }]
        });
        expect(detail?.permissionId).toBe(0);
    });

    it('maps every field of the receipt, keeping large quantities exact', () => {
        const detail = buildTransactionDetail(rawCall(), fullReceipt());

        expect(detail?.receipt).toEqual({
            result: 'REVERT',
            failed: true,
            message: 'boom',
            contractAddress: BASE58_ADDRESS,
            contractResult: ['08c379a0'],
            feeSun: 4_000_000,
            energy: { total: 40_000, fromCallerResources: 10_000, fromDeployer: 5_000, paidByBurningTrx: 25_000, penalty: 2_000, feeSun: 3_500_000 },
            bandwidth: { used: 345, feeSun: 0 },
            packingFeeSun: 1_000,
            withdrawAmountSun: 7,
            unfreezeAmountSun: 8,
            withdrawExpireAmountSun: 9,
            cancelUnfreezeV2AmountSun: { ENERGY: 1_000 },
            exchangeId: '3',
            exchangeReceivedAmount: '9007199254740993',
            exchangeInjectAnotherAmount: '0',
            exchangeWithdrawAnotherAmount: '0',
            shieldedTransactionFeeSun: 0,
            orderDetails: []
        });
    });

    it('keeps every internal transaction, including the ones that moved nothing or were rejected', () => {
        const detail = buildTransactionDetail(rawCall(), fullReceipt());

        expect(detail?.internalTransactions).toEqual([
            { index: 0, hash: 'h1', from: BASE58_ADDRESS, to: BASE58_ADDRESS, note: 'call', rejected: false, values: [{ amount: '0' }] },
            { index: 1, hash: 'h2', from: BASE58_ADDRESS, to: BASE58_ADDRESS, note: 'call', rejected: true, values: [{ tokenId: '1002000', amount: '25' }] }
        ]);
    });

    it('keeps every event log and decodes the standard token transfers', () => {
        const detail = buildTransactionDetail(rawCall(), fullReceipt());

        expect(detail?.events).toHaveLength(1);
        expect(detail?.events[0]).toMatchObject({ logIndex: 0, contractAddress: BASE58_ADDRESS, topics: [TRANSFER_EVENT_TOPIC, ADDRESS_WORD, ADDRESS_WORD] });
        expect(detail?.tokenTransfers).toHaveLength(1);
    });

    it('fills defaults for a receipt java-tron wrote with almost every field left out', () => {
        const info = { id: TX_ID, fee: 0, blockNumber: 1, blockTimeStamp: 0 } as TronGridTransactionInfo;

        const detail = buildTransactionDetail(rawCall(), info);

        expect(detail?.receipt).toMatchObject({ failed: false, message: null, contractResult: [], exchangeId: '0' });
        expect(detail?.receipt.result).toBeUndefined();
        expect(detail?.internalTransactions).toEqual([]);
        expect(detail?.events).toEqual([]);
    });

    it('returns null for a transaction that carries no contract', () => {
        const rawTx = rawCall();
        rawTx.raw_data.contract = [];

        expect(buildTransactionDetail(rawTx, fullReceipt())).toBeNull();
    });
});
