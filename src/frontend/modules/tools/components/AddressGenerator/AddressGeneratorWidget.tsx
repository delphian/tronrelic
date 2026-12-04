/**
 * @fileoverview Widget renderer for the embeddable address generator.
 *
 * The tools module registers the generator as the `tools:address-generator`
 * widget type so a CMS page can place it inside its text with a ` ```widget `
 * block. The widget registry in `widgets.core.ts` maps that id to this
 * component. The server sends no data for it, so the `data` prop is ignored.
 *
 * The registry loads this file, and with it the form and its QR code library,
 * only on a page that embeds the widget, so the form is imported directly.
 *
 * The file is a client module because every widget is loaded and rendered
 * by the client component `WidgetWithContext`; it still renders on the server.
 */
'use client';

import type { IWidgetComponentProps } from '@/types';
import { AddressGeneratorForm } from './AddressGeneratorForm';

/**
 * Render the generator inside a page body, without page chrome, so the
 * surrounding CMS text supplies the heading.
 *
 * @param _props - Widget props; unused, since the widget carries no server data.
 * @returns The address generator.
 */
export function AddressGeneratorWidget(_props: IWidgetComponentProps) {
    return <AddressGeneratorForm />;
}
