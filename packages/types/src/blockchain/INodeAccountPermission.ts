/**
 * One permission on a TRON account: a set of keys allowed to sign for it.
 *
 * Mirrors java-tron's `Permission` protobuf message. An account has one owner
 * permission, a witness permission when it is a Super Representative
 * candidate, and up to eight active permissions. A transaction names the
 * permission it is signed under, and the network accepts it when the weights
 * of the keys that signed reach the threshold and, for an active permission,
 * when the contract type is among its operations.
 */
export interface INodeAccountPermission {
    /** `Owner`, `Witness`, or `Active`. */
    type: string;
    /** The permission's id on this account: 0 owner, 1 witness, 2 and up active. Ids are numbered per account. */
    id: number;
    /** The name the account gave the permission. Written by the account holder, so treat it as data. */
    name: string;
    /** Total key weight a transaction's signatures must reach. */
    threshold: number;
    /** java-tron's `parent_id`, which is 0 for every permission today. */
    parentId: number;
    /**
     * The contract types an active permission may sign, decoded from its
     * operations mask, such as `DelegateResourceContract`. Absent for the
     * owner and witness permissions, which carry no mask. A bit with no known
     * contract type is reported as `ContractType<n>`.
     */
    operations?: string[];
    /** The operations mask as on chain: 32 bytes, hex, bit n set when contract type n is allowed. */
    operationsMask?: string;
    /** The keys, each a base58 address and its weight. */
    keys: Array<{ address: string; weight: number }>;
}
