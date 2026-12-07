/**
 * @fileoverview What the fees paid widget's fetcher hands its component.
 */

import type { IFeesPaidWindow } from './IFeesPaidWindow.js';

/**
 * The server-rendered data of the fees paid widget.
 */
export interface IFeesPaidWidgetData {
    /**
     * The stored chain history a check can read, so the form names the real
     * number of days in the server HTML. Null when chain data cannot be read,
     * and the form then says the check is unavailable.
     */
    window: IFeesPaidWindow | null;
}
