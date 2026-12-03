/**
 * @fileoverview Client shell for `/system/tools`.
 *
 * Holds the tab row and the five panels: Bootstrap, where an admin creates the
 * CMS pages the tools module ships; Settings, the counterparty check's TronScan
 * switch and the vendor state behind it; Schedules and Database, the core scheduler
 * and collection browsers scoped to this module, which surface the staking
 * rewards refresh job and the collection it writes; and Logs, the core log
 * monitor scoped to this module. The tab row is the menu module's Submenu
 * Pattern: the server entry fetches the `tools-admin` namespace and this
 * shell renders it with `MenuNavClient`, driving the active panel from local
 * state and keeping `?tab=` in the address bar as a deep link.
 */
'use client';

import { useCallback, useState } from 'react';
import type { MenuNodeSerialized } from '@/shared';
import type { ICounterpartyCheckAdminStatus, IPageBootstrapRow } from '@/types';
import { TOOLS_ADMIN_SUBMENU_NAMESPACE, TOOLS_JOB_PREFIX } from '@/types';
import { AdminPage } from '../../../../components/layout';
import { MenuNavClient } from '../../../../components/layout/MenuNav/MenuNavClient';
import { SystemLogsMonitor } from '../../../logs';
import { CollectionBrowser } from '../../../database';
import { SchedulerMonitor, type SchedulerJob } from '../../../scheduler';
import { BootstrapTab } from './BootstrapTab';
import { SettingsTab } from './SettingsTab';

/** The page's tab ids; the `?tab=` value carried by each submenu node. */
type ToolsAdminTabId = 'bootstrap' | 'settings' | 'schedules' | 'database' | 'logs';

/** Every valid tab, so the deep link and the click routing share one list. */
const TOOLS_ADMIN_TAB_IDS: ReadonlyArray<ToolsAdminTabId> = ['bootstrap', 'settings', 'schedules', 'database', 'logs'];

/** Prefix of the module's MongoDB collections, under the `module_<id>_` convention. */
const COLLECTION_PREFIX = 'module_tools_';

/**
 * Keep the scheduler rows this module registers. A prefix test rather than a
 * list of names, so a job the module adds later appears with no change here.
 *
 * @param job - One scheduler row.
 * @returns Whether the tools module owns it.
 */
function isToolsJob(job: SchedulerJob): boolean {
    return job.name.startsWith(TOOLS_JOB_PREFIX);
}

/**
 * Log service name the module's entries are stored under. `ToolsModule` logs
 * through `logger.child({ module: 'tools' })`, which the log store files as
 * `tronrelic:tools`.
 */
const LOG_SERVICE = 'tronrelic:tools';

/**
 * Narrow an arbitrary `?tab=` value to a known tab, so the deep link and the
 * click routing share one list of valid tabs.
 *
 * @param tab - The raw value.
 * @returns Whether it names a tab on this page.
 */
function isToolsAdminTabId(tab: string | undefined): tab is ToolsAdminTabId {
    return TOOLS_ADMIN_TAB_IDS.includes(tab as ToolsAdminTabId);
}

/**
 * Read the tab a submenu node points at, falling back to Bootstrap for a
 * malformed node so the page never lands on a blank panel.
 *
 * @param url - The clicked node's url, such as `/system/tools?tab=logs`.
 * @returns The tab to show.
 */
function tabFromUrl(url: string | undefined): ToolsAdminTabId {
    const tab = url?.match(/[?&]tab=([^&]+)/)?.[1];
    return isToolsAdminTabId(tab) ? tab : 'bootstrap';
}

/**
 * Props for {@link ToolsAdminClient}.
 */
interface IToolsAdminClientProps {
    /** The tab row's nodes, read on the server for this admin. */
    submenuTree: MenuNodeSerialized[];
    /** When the backend produced the tab row, seeded onto the menu store. */
    submenuGeneratedAt: string;
    /** The bootstrap rows read on the server, so the Bootstrap tab opens with data; null when the read failed. */
    initialBootstrapPages: IPageBootstrapRow[] | null;
    /** The counterparty check's settings and vendor state read on the server; null when the read failed. */
    initialCounterpartyStatus: ICounterpartyCheckAdminStatus | null;
    /** The `?tab=` value from the request; an unknown or absent value opens Bootstrap. */
    initialTab?: string;
}

/**
 * Tools admin page shell.
 *
 * @param props - The server-read tab row, bootstrap rows, counterparty status, and deep-linked tab.
 * @returns The page.
 */
export function ToolsAdminClient({ submenuTree, submenuGeneratedAt, initialBootstrapPages, initialCounterpartyStatus, initialTab }: IToolsAdminClientProps) {
    const [activeTab, setActiveTab] = useState<ToolsAdminTabId>(isToolsAdminTabId(initialTab) ? initialTab : 'bootstrap');
    const [bootstrapPages, setBootstrapPages] = useState<IPageBootstrapRow[] | null>(initialBootstrapPages);
    // Held here rather than in the Settings tab, for the same reason as the
    // bootstrap rows: switching tabs unmounts the panel and would lose a save.
    const [counterpartyStatus, setCounterpartyStatus] = useState<ICounterpartyCheckAdminStatus | null>(initialCounterpartyStatus);

    /**
     * Switch panels and rewrite the address in place, because `MenuNavClient`
     * cancels the link navigation when `onItemSelect` is set and the address
     * bar would otherwise never show the selected tab.
     */
    const handleTabSelect = useCallback((item: MenuNodeSerialized) => {
        const tab = tabFromUrl(item.url);
        setActiveTab(tab);
        window.history.replaceState(null, '', `/system/tools?tab=${tab}`);
    }, []);

    /**
     * Record a row the backend has just updated. The rows live in this shell
     * rather than in the Bootstrap tab because switching tabs unmounts the
     * panel, which would otherwise discard a page the admin just created and
     * offer Create again for an address that is now held, where a second
     * click only earns a conflict.
     *
     * @param page - The row the create call returned, replacing the row with the same id.
     */
    const handleBootstrapPageUpdated = useCallback((page: IPageBootstrapRow) => {
        setBootstrapPages(current => (current === null ? current : current.map(item => (item.id === page.id ? page : item))));
    }, []);

    return (
        <AdminPage
            title="Tools"
            subtitle="The public TRON tools: create the editable pages this module ships, set up the counterparty check, check the staking rewards refresh, and read its logs."
        >
            <MenuNavClient
                namespace={TOOLS_ADMIN_SUBMENU_NAMESPACE}
                items={submenuTree}
                generatedAt={submenuGeneratedAt}
                ariaLabel="Tools sections"
                activeUrl={`/system/tools?tab=${activeTab}`}
                onItemSelect={handleTabSelect}
            />

            {activeTab === 'bootstrap' && <BootstrapTab pages={bootstrapPages} onPageUpdated={handleBootstrapPageUpdated} />}
            {activeTab === 'settings' && <SettingsTab status={counterpartyStatus} onStatusUpdated={setCounterpartyStatus} />}
            {activeTab === 'schedules' && <SchedulerMonitor jobFilter={isToolsJob} title="Tools Schedules" hideStats />}
            {activeTab === 'database' && <CollectionBrowser prefix={COLLECTION_PREFIX} title="Tools Collections" />}
            {activeTab === 'logs' && <SystemLogsMonitor service={LOG_SERVICE} title="Tools Logs" />}
        </AdminPage>
    );
}
