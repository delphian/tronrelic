/**
 * @fileoverview Check a language's flag code before it is saved.
 *
 * The backend refuses a flag code this build has no flag for. The add form
 * and the edit dialog on `/system/localization` apply the same rule as the
 * administrator types, so the problem shows under the field instead of
 * arriving later as a failed save. When a tree-shake list limits the flags,
 * the message names the ones available.
 */

import { describeUnsupportedFlag } from '@/types';
import { listCountryFlags, resolveCountryFlag } from '../../../components/ui/CountryFlag';

/**
 * Explain what is wrong with a flag code, or return nothing when it is
 * acceptable. Empty is acceptable, because a language works without a flag.
 *
 * @param value - The code as typed, in any letter case.
 * @returns The message to show under the field, or undefined when the code can be saved.
 */
export function describeFlagError(value: string): string | undefined {
    const code = value.trim();
    let message: string | undefined;
    if (code !== '' && resolveCountryFlag(code) === null) {
        message = describeUnsupportedFlag(code, listCountryFlags());
    }
    return message;
}
