/**
 * @fileoverview Widget-type registration for the embeddable fees paid check.
 *
 * Registering the check as a widget type lets a CMS page embed it with a
 * ` ```widget ` block, which is how the proposed fees paid page places the
 * check inside editable text. The frontend renders it with the component
 * keyed on the same id in `widgets.core.ts`.
 *
 * - The fetcher returns the span of stored chain history, so the form states
 *   how many days a check covers in the server HTML.
 * - A fetcher must not throw, because one failing widget would then take the
 *   page down with it. A span that cannot be read is sent as null.
 * - It takes no settings, so it declares an empty settings schema.
 * - It renders nothing taken from its settings and nothing specific to the
 *   visitor, so it is safe to embed in a page any author can propose.
 */

import type {
    FeesPaidChainRead,
    IFeesPaidWidgetData,
    IFeesPaidWindow,
    IRegisterWidgetTypeInput,
    ISystemLogService
} from '@/types';
import { FEES_PAID_WIDGET_TYPE_ID } from '@/types';

/**
 * The quota key a page render's read is charged to. A render has no caller
 * of its own to charge, and the service reuses the span for ten minutes, so
 * this key pays for at most a handful of one-row reads an hour.
 */
const PAGE_RENDER_QUOTA_KEY = 'page-render';

/**
 * Build the registration input for the fees paid widget.
 *
 * A factory rather than a constant because the fetcher needs the service that
 * reads the span, which exists only after the module's `init()`.
 *
 * @param readWindow - Reads the span of stored history; the service's `window`.
 * @param logger - Where a read that threw is recorded, since the fetcher cannot let it reach the page.
 * @returns The input the tools module passes to `IWidgetsService.registerType`.
 */
export function createFeesPaidWidgetType(
    readWindow: (quotaKey: string) => Promise<FeesPaidChainRead<IFeesPaidWindow | null>>,
    logger: ISystemLogService
): IRegisterWidgetTypeInput {
    return {
        id: FEES_PAID_WIDGET_TYPE_ID,
        label: 'Fees Paid Check',
        description: 'The interactive fees paid check: the TRX a TRON wallet burned for energy and bandwidth on its recent contract calls, from stored chain data.',
        category: 'Tools',
        // A read that failed or threw gives the form a null span, and the form
        // then says fee history could not be read instead of naming a number of days.
        defaultDataFetcher: async (): Promise<IFeesPaidWidgetData> => {
            let window: IFeesPaidWindow | null = null;
            try {
                const read = await readWindow(PAGE_RENDER_QUOTA_KEY);
                window = read.status === 'ok' ? read.data : null;
            } catch (error) {
                logger.warn({ error }, 'Fees paid widget could not read the span of stored history');
            }
            return { window };
        },
        configSchema: { type: 'object', properties: {}, additionalProperties: false },
        embeddable: true
    };
}
