/**
 * @fileoverview A counterparty chain read that succeeded.
 */

/**
 * A successful read, carrying data of type `T`.
 */
export interface ICounterpartyChainReadOk<T> {
    /** Marks the successful variant. */
    status: 'ok';
    /** What the read returned. */
    data: T;
}
