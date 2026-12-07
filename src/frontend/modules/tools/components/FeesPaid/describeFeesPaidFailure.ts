/**
 * @fileoverview The message the fees paid form shows when a check fails.
 *
 * The endpoint answers a check it could not run with a `reason`, one of the
 * chain read failure reasons in `@/types`, beside an English sentence. The
 * form words each reason itself so the message can be translated. A failure
 * with no reason, such as the per-minute limit or a dropped connection, falls
 * back to whatever the server said.
 */

import { isAxiosError } from 'axios';
import type { AddressExplorerErrorReason, ITranslator } from '@/types';
import { apiErrorMessage } from '../../api/apiErrorMessage';

/**
 * The translation key and English text for each reason. A lookup rather than
 * a conditional chain, so a reason added to the union without a message here
 * fails the type check.
 */
const REASON_TEXT: Readonly<Record<AddressExplorerErrorReason, readonly [key: string, english: string]>> = {
    quota: ['tools.feesPaid.error.quota', 'You have used this hour\'s allowance of fee checks. Try again within the hour.'],
    busy: ['tools.feesPaid.error.busy', 'The fee check is busy right now. Try again in a moment.'],
    'too-large': ['tools.feesPaid.error.tooLarge', 'This wallet has too much activity to read right now. Try again in a moment.'],
    unavailable: ['tools.feesPaid.error.unavailable', 'Fee history is not available right now.'],
    failed: ['tools.feesPaid.error.failed', 'The check could not read chain data. Try again in a moment.']
};

/**
 * Pick the message to show for a failed check.
 *
 * @param error - What the API call threw.
 * @param t - The page's translate function, so the message follows the page language.
 * @returns The message for the reason the server gave, or the server's own text when it gave no reason.
 */
export function describeFeesPaidFailure(error: unknown, t: ITranslator['t']): string {
    const reason = isAxiosError<{ reason?: AddressExplorerErrorReason }>(error) ? error.response?.data?.reason : undefined;
    const text = reason ? REASON_TEXT[reason] : undefined;

    return text ? t(text[0], text[1]) : apiErrorMessage(error, t(REASON_TEXT.failed[0], REASON_TEXT.failed[1]));
}
