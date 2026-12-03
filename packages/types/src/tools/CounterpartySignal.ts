/**
 * @fileoverview Any one signal of the counterparty check.
 *
 * A union keyed on `id`, so checking `signal.id === 'control'` narrows
 * `signal.detail` to the control detail.
 */

import type { ICounterpartyAccountDetail } from './ICounterpartyAccountDetail.js';
import type { ICounterpartyControlDetail } from './ICounterpartyControlDetail.js';
import type { ICounterpartyDirectExposureDetail } from './ICounterpartyDirectExposureDetail.js';
import type { ICounterpartyFlowExposureDetail } from './ICounterpartyFlowExposureDetail.js';
import type { ICounterpartyImpersonationDetail } from './ICounterpartyImpersonationDetail.js';
import type { ICounterpartyPermissionChangesDetail } from './ICounterpartyPermissionChangesDetail.js';
import type { ICounterpartyRiskTagsDetail } from './ICounterpartyRiskTagsDetail.js';
import type { ICounterpartySignalOf } from './ICounterpartySignalOf.js';
import type { ICounterpartyTronScanDetail } from './ICounterpartyTronScanDetail.js';

/**
 * One signal, with the detail shape that belongs to its id.
 */
export type CounterpartySignal =
    | ICounterpartySignalOf<'risk-tags', ICounterpartyRiskTagsDetail>
    | ICounterpartySignalOf<'account', ICounterpartyAccountDetail>
    | ICounterpartySignalOf<'control', ICounterpartyControlDetail>
    | ICounterpartySignalOf<'tronscan', ICounterpartyTronScanDetail>
    | ICounterpartySignalOf<'direct-exposure', ICounterpartyDirectExposureDetail>
    | ICounterpartySignalOf<'flow-exposure', ICounterpartyFlowExposureDetail>
    | ICounterpartySignalOf<'impersonation', ICounterpartyImpersonationDetail>
    | ICounterpartySignalOf<'permission-changes', ICounterpartyPermissionChangesDetail>;
