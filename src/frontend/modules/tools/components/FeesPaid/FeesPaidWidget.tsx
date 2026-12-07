/**
 * @fileoverview Widget renderer for the embeddable fees paid check.
 *
 * The tools module registers the check as the `tools:fees-paid` widget type so
 * a CMS page can place it inside its text with a ` ```widget ` block. The
 * widget registry in `widgets.core.ts` maps that id to this component. The
 * widget's server-side fetcher sends the span of stored chain history as
 * `data.window`, so the form states how many days a check covers in the
 * page's first HTML.
 *
 * The address chip menu links here with `?address=`. Reading the query string
 * needs a Suspense boundary in the App Router; its fallback is the same form
 * with an empty field, so the card is in the server HTML either way.
 *
 * The file is a client module, as every widget component must be, so React
 * can pass the component from the server-rendered CMS page to the client.
 */
'use client';

import { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import type { IFeesPaidWindow, IWidgetComponentProps } from '@/types';
import { FeesPaidForm } from './FeesPaidForm';

/**
 * Read the span out of the widget's server data, treating anything malformed
 * as "span unknown" so a bad payload shows the form's notice rather than
 * breaking the page.
 *
 * @param data - The widget's `data` prop.
 * @returns The span, or null.
 */
function readHistoryWindow(data: unknown): IFeesPaidWindow | null {
    const span = (data as { window?: IFeesPaidWindow | null } | null)?.window;

    return span && typeof span.days === 'number' && typeof span.end === 'string' ? span : null;
}

/** Props for {@link ForwardedFeesPaidForm}. */
interface IForwardedFeesPaidFormProps {
    /** The span of stored history read on the server, or null when it could not be read. */
    historyWindow: IFeesPaidWindow | null;
}

/**
 * The form with its address filled from the page link, so a visitor arriving
 * from an address chip or a shared link does not enter the address again.
 *
 * @param props - The server-read span.
 * @returns The form, started on the forwarded address.
 */
function ForwardedFeesPaidForm({ historyWindow }: IForwardedFeesPaidFormProps) {
    const searchParams = useSearchParams();

    return <FeesPaidForm historyWindow={historyWindow} initialAddress={searchParams.get('address') ?? ''} />;
}

/**
 * Render the check inside a page body, without page chrome, so the
 * surrounding CMS text supplies the heading.
 *
 * @param props - Widget props carrying the server-read span.
 * @returns The fees paid check.
 */
export function FeesPaidWidget({ data }: IWidgetComponentProps) {
    const historyWindow = readHistoryWindow(data);

    return (
        <Suspense fallback={<FeesPaidForm historyWindow={historyWindow} />}>
            <ForwardedFeesPaidForm historyWindow={historyWindow} />
        </Suspense>
    );
}
