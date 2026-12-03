/**
 * @fileoverview Widget renderer for the embeddable counterparty check.
 *
 * The tools module registers the check as the `tools:counterparty-check`
 * widget type so a CMS page can place it inside its text with a ` ```widget `
 * block. The widget registry in `widgets.core.ts` maps that id to this
 * component. The server sends no data for it, so the `data` prop is ignored.
 *
 * The address chip menu links here with `?address=`, and a link may also
 * carry `?direction=send` or `?direction=receive`. Reading the query string
 * needs a Suspense boundary in the App Router; its fallback is the same form
 * with empty values, so the card is in the server HTML either way. Neither
 * value runs a check: a visitor always presses the button themselves.
 *
 * The file is a client module, as every widget component must be, so React
 * can pass the component from the server-rendered CMS page to the client.
 */
'use client';

import { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import type { IWidgetComponentProps } from '@/types';
import { CounterpartyCheckForm } from './CounterpartyCheckForm';

/**
 * The form with its address and direction filled from the page link, so a
 * visitor arriving from an address chip does not enter the address again.
 */
function ForwardedCounterpartyCheckForm() {
    const searchParams = useSearchParams();

    return (
        <CounterpartyCheckForm
            initialAddress={searchParams.get('address') ?? ''}
            initialDirection={searchParams.get('direction') ?? 'send'}
        />
    );
}

/**
 * Render the check inside a page body, without page chrome, so the
 * surrounding CMS text supplies the heading.
 *
 * @param _props - Widget props; unused, since the widget carries no server data.
 * @returns The counterparty check.
 */
export function CounterpartyCheckWidget(_props: IWidgetComponentProps) {
    return (
        <Suspense fallback={<CounterpartyCheckForm />}>
            <ForwardedCounterpartyCheckForm />
        </Suspense>
    );
}
