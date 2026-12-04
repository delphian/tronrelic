/**
 * @fileoverview Widget renderer for the embeddable Address Origins tracer.
 *
 * The tools module registers the tracer as the `tools:address-origins` widget
 * type so a CMS page can place it inside its text with a ` ```widget ` block.
 * The widget registry in `widgets.core.ts` maps that id to this component.
 * The server sends no data for it, so the `data` prop is ignored.
 *
 * - The registry loads this file, and with it the tracer, which is the
 *   largest tool, only on a page that embeds the widget, so the tracer is
 *   imported directly.
 * - The address chip menu links here with an `?address=` value, which the
 *   widget passes to the tool. Reading the query string needs a Suspense
 *   boundary in the App Router; its fallback is the same tool with an empty
 *   first row, so the tool is in the server HTML either way.
 *
 * The file is a client module because every widget is loaded and rendered
 * by the client component `WidgetWithContext`; it still renders on the server.
 */
'use client';

import { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import type { IWidgetComponentProps } from '@/types';
import { AddressOriginsTool } from './AddressOriginsTool';

/**
 * The tracer with its first row filled from the page link's `?address=`
 * value, so a visitor arriving from an address chip does not paste it again.
 */
function ForwardedAddressOriginsTool() {
    const searchParams = useSearchParams();

    return <AddressOriginsTool initialAddress={searchParams.get('address') ?? ''} />;
}

/**
 * Render the tracer inside a page body, without page chrome, so the
 * surrounding CMS text supplies the heading.
 *
 * @param _props - Widget props; unused, since the widget carries no server data.
 * @returns The Address Origins tracer.
 */
export function AddressOriginsWidget(_props: IWidgetComponentProps) {
    return (
        <Suspense fallback={<AddressOriginsTool />}>
            <ForwardedAddressOriginsTool />
        </Suspense>
    );
}
