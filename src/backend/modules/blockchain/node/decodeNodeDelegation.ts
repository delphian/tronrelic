/**
 * @fileoverview Decodes one Stake 2.0 delegation from `/wallet/getdelegatedresourcev2`.
 *
 * - Read with `visible` set, so `from` and `to` are base58.
 * - java-tron omits an amount of 0 and a lock time it never set.
 * - A lock time can be in the past: the locked record stays until the delegator changes it.
 */
import type { INodeDelegation } from '@/types';
import { protoAddress, protoNumber, protoRecord, protoTime } from '../protobufValues.js';
import { optionalField } from './optionalField.js';

/**
 * Decode one delegation.
 *
 * @param raw - One entry of the reply's `delegatedResource` list.
 * @returns The delegation.
 */
export function decodeNodeDelegation(raw: unknown): INodeDelegation {
    const fields = protoRecord(raw);

    return {
        from: protoAddress(fields.from),
        to: protoAddress(fields.to),
        energySun: protoNumber(fields.frozen_balance_for_energy),
        bandwidthSun: protoNumber(fields.frozen_balance_for_bandwidth),
        ...optionalField('energyLockedUntil', protoTime(fields.expire_time_for_energy)),
        ...optionalField('bandwidthLockedUntil', protoTime(fields.expire_time_for_bandwidth))
    };
}
