/**
 * @fileoverview Admin API call for the Settings tab of `/system/tools`.
 *
 * The tab switches the counterparty check's TronScan lookup on or off and
 * shows whether the TronScan vendor itself is ready. This call runs in the
 * browser with the admin's session cookie; the server entry reads the first
 * status itself so the tab renders with data.
 */

import type { ICounterpartyCheckAdminStatus, ICounterpartyCheckSettings } from '@/types';
import { apiClient } from '../../../lib/api';
import { apiErrorMessage } from './apiErrorMessage';

/**
 * Save the counterparty check's settings.
 *
 * @param patch - The settings to change; omitted fields keep their stored value.
 * @returns The status after the save, including the vendor state, so the tab
 *   shows what the check will actually do.
 * @throws Error carrying the backend's explanation when the save is refused.
 */
export async function updateCounterpartySettings(patch: Partial<ICounterpartyCheckSettings>): Promise<ICounterpartyCheckAdminStatus> {
    let status: ICounterpartyCheckAdminStatus;
    try {
        const response = await apiClient.put('/admin/tools/counterparty-check/settings', patch);
        status = response.data.status as ICounterpartyCheckAdminStatus;
    } catch (error) {
        throw new Error(apiErrorMessage(error, 'The settings could not be saved.'));
    }

    return status;
}
