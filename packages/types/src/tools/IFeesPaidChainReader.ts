/**
 * @fileoverview The chain reads behind the fees paid check.
 *
 * The tools module depends on this interface rather than on the blockchain
 * module's query code, so the check can be tested with a fake and the SQL
 * stays in the blockchain module beside the other chain reads. Each method
 * returns a read that succeeded or failed with a reason. Neither throws for a
 * read that failed.
 */

import type { FeesPaidChainRead } from './FeesPaidChainRead.js';
import type { IFeesPaidBurnQuery } from './IFeesPaidBurnQuery.js';
import type { IFeesPaidChainBurn } from './IFeesPaidChainBurn.js';
import type { IFeesPaidWindow } from './IFeesPaidWindow.js';

/**
 * Reads one wallet's fees from the stored chain data.
 */
export interface IFeesPaidChainReader {
    /**
     * Read the span of stored blocks that carry receipts.
     *
     * @param quotaKey - The id the read is charged to.
     * @returns The span, null when no such block is stored, or why the read failed.
     */
    window(quotaKey: string): Promise<FeesPaidChainRead<IFeesPaidWindow | null>>;

    /**
     * Sum the fees of one wallet's newest contract calls inside a span.
     *
     * @param query - The wallet, the span, the call limit, and the quota key.
     * @returns The figures, all zero when the wallet signed no calls, or why the read failed.
     */
    burn(query: IFeesPaidBurnQuery): Promise<FeesPaidChainRead<IFeesPaidChainBurn>>;
}
