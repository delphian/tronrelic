/**
 * @fileoverview Turn a chain query tool's failure into a reason a page can explain.
 *
 * The address page and the counterparty check both call the chain query
 * tools' handlers directly and show visitors why a read failed. They must
 * agree on what each failure means, so the mapping lives here once.
 *
 * @module backend/modules/blockchain/chain-query/toChainReadErrorReason
 */

import type { AddressExplorerErrorReason } from '@/types';

/**
 * Map a tool envelope's `errorKind` and `errorReason` to a visitor-facing reason.
 *
 * A read stopped by a size limit or by the call's deadline was too big for
 * this address, which a caller can answer by reading a shorter span. A
 * used-up quota or a full concurrency slot is not fixed by asking for less,
 * so those keep their own reasons.
 *
 * @param kind - The tool's `errorKind`.
 * @param reason - The tool's `errorReason`, set for limit errors.
 * @returns The reason to show; `failed` for anything unexpected.
 */
export function toChainReadErrorReason(kind: unknown, reason: unknown): AddressExplorerErrorReason {
    let result: AddressExplorerErrorReason = 'failed';
    if (kind === 'unavailable') {
        result = 'unavailable';
    } else if (kind === 'limit') {
        result = reason === 'quota' ? 'quota' : reason === 'concurrency' ? 'busy' : 'too-large';
    }
    return result;
}
