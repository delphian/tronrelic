/**
 * @fileoverview /system/tools server entry.
 *
 * Reads the page's tab row, the Bootstrap tab's rows, and the Settings tab's
 * counterparty check status with the admin's session cookie, so the page
 * renders with real data on first paint, and hands them to the client shell.
 * Admin-gated by the /system layout.
 */

import { cookies } from 'next/headers';
import type { ICounterpartyCheckAdminStatus, IPageBootstrapRow } from '@/types';
import { TOOLS_ADMIN_SUBMENU_NAMESPACE } from '@/types';
import { getServerSideApiUrl } from '../../../../../../lib/api-url';
import { fetchMenuNamespace } from '../../../../../../modules/menu/server';
import { ToolsAdminClient } from '../../../../../../modules/tools';

/**
 * Read the bootstrap rows as the signed-in admin.
 *
 * @param cookieHeader - The request's cookies, which carry the admin session.
 * @returns The rows, or null when the backend could not be read, which the
 *   tab shows as a load failure rather than as an empty list.
 */
async function fetchBootstrapPages(cookieHeader: string): Promise<IPageBootstrapRow[] | null> {
    let pages: IPageBootstrapRow[] | null = null;
    try {
        const response = await fetch(`${getServerSideApiUrl()}/api/admin/tools/bootstrap`, {
            // Admin-only and changes on every create, so never cached.
            cache: 'no-store',
            headers: cookieHeader ? { Cookie: cookieHeader } : undefined
        });
        if (response.ok) {
            pages = (await response.json() as { pages: IPageBootstrapRow[] }).pages;
        } else {
            console.error('Failed to fetch tools bootstrap pages:', response.status, response.statusText);
        }
    } catch (error) {
        console.error('Error fetching tools bootstrap pages:', error);
    }

    return pages;
}

/**
 * Read the counterparty check's settings and the TronScan vendor state as
 * the signed-in admin.
 *
 * @param cookieHeader - The request's cookies, which carry the admin session.
 * @returns The status, or null when the backend could not be read, which the
 *   tab shows as a load failure rather than as default settings.
 */
async function fetchCounterpartyStatus(cookieHeader: string): Promise<ICounterpartyCheckAdminStatus | null> {
    let status: ICounterpartyCheckAdminStatus | null = null;
    try {
        const response = await fetch(`${getServerSideApiUrl()}/api/admin/tools/counterparty-check/settings`, {
            // Admin-only and changes on every save, so never cached.
            cache: 'no-store',
            headers: cookieHeader ? { Cookie: cookieHeader } : undefined
        });
        if (response.ok) {
            status = (await response.json() as { status: ICounterpartyCheckAdminStatus }).status;
        } else {
            console.error('Failed to fetch counterparty check settings:', response.status, response.statusText);
        }
    } catch (error) {
        console.error('Error fetching counterparty check settings:', error);
    }

    return status;
}

/**
 * Tools admin page (server entry).
 *
 * @param props - Next.js route props.
 * @param props.searchParams - The `?tab=` deep link, read here so a refreshed
 *   or shared link opens on the selected tab.
 * @returns The client shell seeded with the tab row and bootstrap rows.
 */
export default async function ToolsAdminPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
    const cookieHeader = (await cookies()).toString();
    const [submenu, bootstrapPages, counterpartyStatus, { tab }] = await Promise.all([
        fetchMenuNamespace(TOOLS_ADMIN_SUBMENU_NAMESPACE, cookieHeader),
        fetchBootstrapPages(cookieHeader),
        fetchCounterpartyStatus(cookieHeader),
        searchParams
    ]);

    return (
        <ToolsAdminClient
            submenuTree={submenu.roots}
            submenuGeneratedAt={submenu.generatedAt}
            initialBootstrapPages={bootstrapPages}
            initialCounterpartyStatus={counterpartyStatus}
            initialTab={tab}
        />
    );
}
