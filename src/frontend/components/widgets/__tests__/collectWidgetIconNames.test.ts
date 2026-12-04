/// <reference types="vitest" />

/**
 * Tests for the icon names the root layout reads out of widget data.
 *
 * A tray link icon missing from this list is not rendered on the server, so
 * opening the sign-in tray would load the whole lucide-react library in the
 * browser, which is the cost the server-rendered icon seed exists to remove.
 */

import { describe, it, expect } from 'vitest';
import type { IWidgetData } from '@/types';
import { collectWidgetIconNames } from '../collectWidgetIconNames';

/** Build a resolved widget with only the fields the collector reads. */
function widget(id: string, data: unknown, children?: IWidgetData[]): IWidgetData {
    return { id, zone: 'site-top', pluginId: 'core', order: 0, data, children };
}

describe('collectWidgetIconNames', () => {
    it('collects the icon of each sign-in tray link, including in a nested button, once each', () => {
        const widgets = [
            widget('core:auth-button', { links: [{ icon: 'Wallet' }, { icon: 'User' }] }),
            widget('core:layout-group', {}, [widget('core:auth-button', { links: [{ icon: 'Wallet' }, { icon: 'Settings' }] })])
        ];
        expect(collectWidgetIconNames(widgets)).toEqual(['Wallet', 'User', 'Settings']);
    });

    it('skips links with a missing or empty icon and data without a links array', () => {
        const widgets = [
            widget('core:auth-button', { links: [{ icon: '' }, null, { label: 'No icon' }] }),
            widget('core:auth-button', null)
        ];
        expect(collectWidgetIconNames(widgets)).toEqual([]);
    });

    it('ignores widgets that draw no menu icons from their data', () => {
        expect(collectWidgetIconNames([widget('core:main-menu', { namespace: 'main' })])).toEqual([]);
    });
});
