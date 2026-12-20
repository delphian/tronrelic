/**
 * Tests for the core transaction-detail AI tool. Covers the behaviors the tool
 * still owns now that governance is core: malformed ids are rejected before any
 * lookup, resolved and not-found outcomes return the right shape, failures are
 * reported in words that do not read as "not found", and the tool declares its
 * read/internal capability so the governor classifies it. Rate limiting and
 * audit are the governor's concern and are tested with the AI tools module,
 * not here.
 *
 * The shaping cases pin the context-window guards. Every field of the detail
 * reaches the model, but a third party controls memos, event data, and
 * deployment parameters, so text is cut, long lists carry totals, and an
 * oversized parameter is collapsed rather than returned whole.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { ITransactionDetailService, ITransactionDetail, IContractEvent } from '@/types';
import { buildTransactionTool } from '../transaction-ai-tools.js';
import { TransactionNotYetAvailableError } from '../TransactionNotYetAvailableError.js';
import { TRANSFER_EVENT_TOPIC } from '../contract-events.js';

const VALID_TXID = 'a'.repeat(64);

/** A 32-byte topic word holding a 20-byte address, as an indexed event argument is laid out. */
const ADDRESS_WORD = `${'0'.repeat(24)}a614f803b6fd780986a42c78ec9c7f77e6ded13c`;

/** A minimal resolved transaction for the detail-service mock. */
function sampleTx(txId: string, overrides: Partial<ITransactionDetail> = {}): ITransactionDetail {
    return {
        txId,
        blockNumber: 100,
        timestamp: new Date(),
        type: 'TransferContract',
        status: 'SUCCESS',
        from: { address: 'Tfrom' },
        to: { address: 'Tto' },
        feeSun: 0,
        memo: null,
        parameters: {},
        permissionId: 0,
        signatures: [],
        signers: [],
        refBlockBytes: '',
        refBlockHash: '',
        contractCount: 1,
        receipt: {
            failed: false,
            message: null,
            contractResult: [],
            feeSun: 0,
            energy: { total: 0, fromCallerResources: 0, fromDeployer: 0, paidByBurningTrx: 0, penalty: 0, feeSun: 0 },
            bandwidth: { used: 0, feeSun: 0 },
            packingFeeSun: 0,
            withdrawAmountSun: 0,
            unfreezeAmountSun: 0,
            withdrawExpireAmountSun: 0,
            cancelUnfreezeV2AmountSun: {},
            exchangeId: '0',
            exchangeReceivedAmount: '0',
            exchangeInjectAnotherAmount: '0',
            exchangeWithdrawAnotherAmount: '0',
            shieldedTransactionFeeSun: 0,
            orderDetails: []
        },
        internalTransactions: [],
        events: [],
        tokenTransfers: [],
        ...overrides
    };
}

/** Build one TRC-20 Transfer event log at the given position. */
function transferEvent(logIndex: number): IContractEvent {
    return {
        eventId: `${VALID_TXID}:${logIndex}`,
        txId: VALID_TXID,
        logIndex,
        contractAddress: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
        topics: [TRANSFER_EVENT_TOPIC, ADDRESS_WORD, ADDRESS_WORD],
        data: (5).toString(16).padStart(64, '0')
    };
}

describe('transaction AI tool', () => {
    let detailService: { getTransactionById: ReturnType<typeof vi.fn> };
    let handler: (input: Record<string, unknown>) => Promise<unknown>;

    beforeEach(() => {
        detailService = { getTransactionById: vi.fn() };
        const tool = buildTransactionTool(detailService as unknown as ITransactionDetailService);
        handler = tool.handler;
    });

    it('declares a read/internal capability that surfaces untrusted memo content', () => {
        const tool = buildTransactionTool(detailService as unknown as ITransactionDetailService);

        expect(tool.capability).toEqual({ sideEffect: 'read', reversible: true, sensitivity: 'internal', surfacesUntrustedContent: true });
    });

    it('rejects a malformed txId before any lookup', async () => {
        const result = await handler({ txId: 'not-a-hash' });

        expect(result).toMatchObject({ success: false });
        expect(detailService.getTransactionById).not.toHaveBeenCalled();
    });

    it('resolves a valid transaction', async () => {
        detailService.getTransactionById.mockResolvedValue(sampleTx(VALID_TXID));

        const result = await handler({ txId: VALID_TXID });

        expect(result).toMatchObject({
            success: true,
            transaction: {
                txId: VALID_TXID,
                receipt: { bandwidth: { used: 0, feeSun: 0 } },
                internalTransactions: { total: 0, returned: 0, truncated: false, calls: [] },
                events: { total: 0, returned: 0, truncated: false, logs: [] }
            }
        });
        expect(detailService.getTransactionById).toHaveBeenCalledWith(VALID_TXID);
    });

    it('returns a null transaction when the lookup finds nothing', async () => {
        detailService.getTransactionById.mockResolvedValue(null);

        const result = await handler({ txId: VALID_TXID });

        expect(result).toMatchObject({ success: true, transaction: null });
    });

    it('decodes a well-known event and leaves the repeated token transfers out', async () => {
        detailService.getTransactionById.mockResolvedValue(sampleTx(VALID_TXID, { events: [transferEvent(0)] }));

        const result = await handler({ txId: VALID_TXID }) as { transaction: Record<string, any> };

        const [log] = result.transaction.events.logs;
        expect(log.event).toBe('Transfer(address,address,uint256)');
        expect(log.fields.amount).toBe('5');
        expect(log.topics).toBeUndefined();
        expect(result.transaction.tokenTransfers).toBeUndefined();
    });

    it('caps internal transactions and events and reports the totals', async () => {
        const internal = Array.from({ length: 250 }, (_, index) => ({
            index, hash: '', from: 'Ta', to: 'Tb', note: 'call', rejected: false, values: []
        }));
        const events = Array.from({ length: 120 }, (_, index) => transferEvent(index));
        detailService.getTransactionById.mockResolvedValue(sampleTx(VALID_TXID, { internalTransactions: internal, events }));

        const result = await handler({ txId: VALID_TXID }) as { transaction: Record<string, any> };

        expect(result.transaction.internalTransactions).toMatchObject({ total: 250, returned: 200, truncated: true });
        expect(result.transaction.events).toMatchObject({ total: 120, returned: 100, truncated: true });
    });

    it('cuts long third-party text and names the method a contract call used', async () => {
        detailService.getTransactionById.mockResolvedValue(sampleTx(VALID_TXID, {
            type: 'TriggerSmartContract',
            memo: 'x'.repeat(2_000),
            parameters: { data: `a9059cbb${'0'.repeat(128)}` }
        }));

        const result = await handler({ txId: VALID_TXID }) as { transaction: Record<string, any> };

        expect(result.transaction.memo).toContain('(2000 characters)');
        expect(result.transaction.memo.length).toBeLessThan(600);
        expect(result.transaction.method).toEqual({ selector: 'a9059cbb', signature: 'transfer(address,uint256)' });
    });

    it('collapses an oversized parameter from the bottom so its top levels stay readable', async () => {
        const entrys = Array.from({ length: 100 }, (_, index) => ({
            name: `method${index}`,
            inputs: Array.from({ length: 50 }, (_, input) => ({ name: `argument${input}`, type: 'uint256' }))
        }));
        detailService.getTransactionById.mockResolvedValue(sampleTx(VALID_TXID, {
            type: 'CreateSmartContract',
            parameters: { owner_address: 'Towner', new_contract: { name: 'Big', origin_energy_limit: '10000000', abi: { entrys } } }
        }));

        const result = await handler({ txId: VALID_TXID }) as { transaction: Record<string, any> };

        const { parameters } = result.transaction;
        expect(JSON.stringify(parameters).length).toBeLessThanOrEqual(20_000);
        expect(parameters.new_contract.name).toBe('Big');
        expect(parameters.new_contract.origin_energy_limit).toBe('10000000');
        expect(typeof parameters.new_contract.abi.entrys).toBe('string');
    });

    it('returns a sanitized error that does not claim the transaction is missing when the lookup throws', async () => {
        detailService.getTransactionById.mockRejectedValue(new Error('boom'));

        const result = await handler({ txId: VALID_TXID });

        expect(result).toMatchObject({ success: false });
        const { error } = result as { error: string };
        expect(error).not.toContain('boom');
        expect(error).toContain('does not mean the transaction is missing');
    });

    it('tells the model to retry shortly when the node has served only part of the transaction', async () => {
        detailService.getTransactionById.mockRejectedValue(new TransactionNotYetAvailableError(VALID_TXID));

        const result = await handler({ txId: VALID_TXID });

        expect(result).toMatchObject({ success: false });
        const { error } = result as { error: string };
        expect(error).toContain('Try again in a few seconds');
        expect(error).toContain('does not mean the transaction is missing');
    });
});
