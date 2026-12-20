/**
 * @fileoverview java-tron's numeric contract type ids, by name.
 *
 * An active permission's operations mask lists the contract types it may sign
 * as bits, where bit n is contract type n of java-tron's `ContractType` enum.
 * Reading the mask needs the enum's names.
 *
 * - Source: `Transaction.Contract.ContractType` in java-tron's `Tron.proto`.
 * - Ids 7, 21 to 29, 34 to 40, 47, and 50 are unused.
 */

/** Contract type names by enum id. */
const CONTRACT_TYPE_NAMES: Readonly<Record<number, string>> = {
    0: 'AccountCreateContract',
    1: 'TransferContract',
    2: 'TransferAssetContract',
    3: 'VoteAssetContract',
    4: 'VoteWitnessContract',
    5: 'WitnessCreateContract',
    6: 'AssetIssueContract',
    8: 'WitnessUpdateContract',
    9: 'ParticipateAssetIssueContract',
    10: 'AccountUpdateContract',
    11: 'FreezeBalanceContract',
    12: 'UnfreezeBalanceContract',
    13: 'WithdrawBalanceContract',
    14: 'UnfreezeAssetContract',
    15: 'UpdateAssetContract',
    16: 'ProposalCreateContract',
    17: 'ProposalApproveContract',
    18: 'ProposalDeleteContract',
    19: 'SetAccountIdContract',
    20: 'CustomContract',
    30: 'CreateSmartContract',
    31: 'TriggerSmartContract',
    32: 'GetContract',
    33: 'UpdateSettingContract',
    41: 'ExchangeCreateContract',
    42: 'ExchangeInjectContract',
    43: 'ExchangeWithdrawContract',
    44: 'ExchangeTransactionContract',
    45: 'UpdateEnergyLimitContract',
    46: 'AccountPermissionUpdateContract',
    48: 'ClearABIContract',
    49: 'UpdateBrokerageContract',
    51: 'ShieldedTransferContract',
    52: 'MarketSellAssetContract',
    53: 'MarketCancelOrderContract',
    54: 'FreezeBalanceV2Contract',
    55: 'UnfreezeBalanceV2Contract',
    56: 'WithdrawExpireUnfreezeContract',
    57: 'DelegateResourceContract',
    58: 'UnDelegateResourceContract',
    59: 'CancelAllUnfreezeV2Contract'
};

/**
 * Name a contract type by its enum id, so a permission's allowed operations
 * read as contract types rather than bit positions.
 *
 * @param id - The enum id, which is the bit position in an operations mask.
 * @returns The name, or `ContractType<id>` for an id java-tron does not
 *   define, so a bit set by a later protocol version is still reported.
 */
export function contractTypeName(id: number): string {
    return CONTRACT_TYPE_NAMES[id] ?? `ContractType${id}`;
}
