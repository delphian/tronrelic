'use client';

/**
 * @fileoverview Structure tab of /system/pages: the roots pages are placed
 * under.
 *
 * The page structure decides where each page sits in the site without
 * looking at the page's address. A root is a section such as Articles or
 * Tools. A page placed under a root shows that root in its breadcrumb trail
 * and, when the root serves its own landing page, appears there as a card.
 *
 * The tab loads the structure and the site's page list, draws one panel per
 * root and a panel for adding a root, and makes every request. Each change
 * answers with the whole structure, so the tab replaces its copy and every
 * panel redraws from it; moving a page changes two roots at once, and
 * patching them separately could leave the two panels disagreeing.
 */

import { useCallback, useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import type { IPage, IPageStructureRootInput, IPageStructureRootView } from '@/types';
import { Stack } from '../../../../../../../components/layout';
import { Button } from '../../../../../../../components/ui/Button';
import { ConfirmDialog } from '../../../../../../../components/ui/ConfirmDialog';
import { useModal } from '../../../../../../../components/ui/ModalProvider';
import { Panel } from '../../../../../../../components/ui/Panel';
import { useToast } from '../../../../../../../components/ui/ToastProvider';
import { StructureRootFields } from '../components/StructureRootFields';
import type { IStructureRootDraft } from '../components/StructureRootFields';
import { StructureRootPanel } from '../components/StructureRootPanel';
import type { IStructurePageOption } from '../components/StructureRootPanel';
import styles from './StructureTab.module.scss';

/** Key the "Add a root" panel's busy state and error are filed under, beside the root ids. */
const NEW_ROOT_KEY = 'new';

/** Pages asked for per request while loading the page list; the admin list endpoint's maximum. */
const PAGE_BATCH = 100;

/** The fields of the "Add a root" panel before the admin types anything. */
const EMPTY_DRAFT: IStructureRootDraft = { label: '', url: '', description: '', seoTitle: '', servesLandingPage: true };

/**
 * Send one page structure request and return the structure it answers with.
 *
 * @param method - The HTTP method.
 * @param path - The path under `/api/admin/pages/structure`, or empty for the list.
 * @param body - The JSON body, for a request that has one.
 * @returns Every root, as it stands after the request.
 * @throws An error carrying the backend's message when the request is refused.
 */
async function requestStructure(method: string, path: string, body?: unknown): Promise<IPageStructureRootView[]> {
    const response = await fetch(`/api/admin/pages/structure${path}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    const data = await response.json().catch(() => ({})) as { roots?: IPageStructureRootView[]; message?: string; error?: string };
    if (!response.ok) {
        throw new Error(data.message || data.error || `Request failed: ${response.statusText}`);
    }

    return data.roots ?? [];
}

/**
 * Load every live page on the site for the page picker, one batch at a time.
 * The admin list is paged, and a root can hold any page, so the picker needs
 * them all rather than the first batch.
 *
 * @returns The pages, newest first.
 * @throws When a batch cannot be loaded.
 */
async function fetchAllPages(): Promise<IPage[]> {
    const pages: IPage[] = [];
    let total = Number.POSITIVE_INFINITY;
    while (pages.length < total) {
        const response = await fetch(`/api/admin/pages?limit=${PAGE_BATCH}&skip=${pages.length}`, {
            headers: { 'Content-Type': 'application/json' }
        });
        if (!response.ok) {
            throw new Error(`Failed to fetch pages: ${response.statusText}`);
        }
        const data = await response.json() as { pages: IPage[]; total: number };
        pages.push(...data.pages);
        // An empty batch ends the loop even if the total says more remain,
        // which it can when a page is deleted while the list is loading.
        total = data.pages.length === 0 ? pages.length : data.total;
    }

    return pages;
}

/**
 * Pages structure tab: every root with its pages, and a form to add a root.
 *
 * @returns The tab.
 */
export function StructureTab() {
    const [roots, setRoots] = useState<IPageStructureRootView[]>([]);
    const [pages, setPages] = useState<IPage[]>([]);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [busyKey, setBusyKey] = useState<string | null>(null);
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [newDraft, setNewDraft] = useState<IStructureRootDraft>(EMPTY_DRAFT);
    const { push } = useToast();
    const { open, close } = useModal();

    /** Load the structure and the page list once the tab mounts. */
    useEffect(() => {
        let cancelled = false;

        /** Fetch both lists together and store them unless the tab has gone. */
        const load = async (): Promise<void> => {
            try {
                const [loadedRoots, loadedPages] = await Promise.all([requestStructure('GET', ''), fetchAllPages()]);
                if (!cancelled) {
                    setRoots(loadedRoots);
                    setPages(loadedPages);
                    setLoadError(null);
                }
            } catch (error) {
                if (!cancelled) {
                    setLoadError(error instanceof Error ? error.message : 'Failed to load the page structure');
                }
            } finally {
                if (!cancelled) {
                    setLoading(false);
                }
            }
        };
        void load();

        return () => {
            cancelled = true;
        };
    }, []);

    /**
     * Run one change, replace the structure with what it answers, and report
     * the outcome. A refusal is shown in the panel it concerns, where the
     * admin can correct it; success is a toast, so the panels do not shift.
     *
     * @param key - The root id, or the "Add a root" key, the change belongs to.
     * @param change - Sends the request and resolves with the new structure.
     * @param successTitle - The toast shown when the change is saved.
     * @returns True when the change was saved.
     */
    const run = useCallback(async (
        key: string,
        change: () => Promise<IPageStructureRootView[]>,
        successTitle: string
    ): Promise<boolean> => {
        let saved = false;
        setBusyKey(key);
        setErrors((current) => Object.fromEntries(Object.entries(current).filter(([entryKey]) => entryKey !== key)));
        try {
            setRoots(await change());
            push({ tone: 'success', title: successTitle });
            saved = true;
        } catch (error) {
            const message = error instanceof Error ? error.message : 'The change could not be saved';
            setErrors((current) => ({ ...current, [key]: message }));
        } finally {
            setBusyKey(null);
        }

        return saved;
    }, [push]);

    /** Create the root typed into the "Add a root" panel, then clear the panel. */
    const createRoot = useCallback(async (): Promise<void> => {
        const input: IPageStructureRootInput = { ...newDraft };
        const saved = await run(NEW_ROOT_KEY, () => requestStructure('POST', '/roots', input), 'Root added');
        if (saved) {
            setNewDraft(EMPTY_DRAFT);
        }
    }, [newDraft, run]);

    /**
     * Save a root's fields.
     *
     * @param rootId - The root being saved.
     * @param patch - The fields from its form.
     */
    const saveRoot = useCallback((rootId: string, patch: IPageStructureRootInput): void => {
        void run(rootId, () => requestStructure('PATCH', `/roots/${encodeURIComponent(rootId)}`, patch), 'Root saved');
    }, [run]);

    /**
     * Replace a root's ordered page list.
     *
     * @param rootId - The root whose pages changed.
     * @param pageIds - The page ids in their new order.
     */
    const setRootPages = useCallback((rootId: string, pageIds: string[]): void => {
        void run(rootId, () => requestStructure('PUT', `/roots/${encodeURIComponent(rootId)}/pages`, { pageIds }), 'Pages saved');
    }, [run]);

    /**
     * Ask before deleting a root, then delete it. The pages under it are not
     * deleted; they lose their place, and so the root step of their trail.
     *
     * @param root - The root whose delete button was pressed.
     */
    const deleteRoot = useCallback((root: IPageStructureRootView): void => {
        const modalId = open({
            title: 'Delete root',
            content: (
                <ConfirmDialog
                    label={root.label}
                    confirmLabel="Delete"
                    message={(
                        <>
                            Delete the root <strong>{root.label}</strong>? The pages under it are kept, but they lose
                            this root from their breadcrumb trail
                            {root.servesLandingPage ? `, and the landing page at ${root.url} stops being served.` : '.'}
                        </>
                    )}
                    onConfirm={async () => {
                        await run(root.id, () => requestStructure('DELETE', `/roots/${encodeURIComponent(root.id)}`), 'Root deleted');
                        close(modalId);
                    }}
                    onCancel={() => close(modalId)}
                />
            )
        });
    }, [open, close, run]);

    /**
     * List the pages that can be added to a root: every live page that is
     * not already under it, each with the root it sits under now.
     *
     * @param root - The root the picker belongs to.
     * @returns The picker's options, in page list order.
     */
    const optionsFor = (root: IPageStructureRootView): IStructurePageOption[] => {
        const options: IStructurePageOption[] = [];
        for (const page of pages) {
            const id = page.contentId;
            if (id && !page.deletedAt && !root.pages.some((placed) => placed.id === id)) {
                const holder = roots.find((candidate) => candidate.pages.some((placed) => placed.id === id));
                options.push({ id, title: page.title, slug: page.slug, placedUnder: holder?.label ?? null });
            }
        }

        return options;
    };

    return (
        <Stack gap="md">
            <p className="text-muted">
                A root is a section of the site, such as Articles or Tools. A page placed under a root shows that
                root in its breadcrumb trail, whatever the page&apos;s own address is, and is listed on the
                root&apos;s landing page when the root serves one. A page sits under one root at most.
            </p>
            {loadError && <div className="alert" role="alert">{loadError}</div>}
            {loading && <p className="text-muted">Loading…</p>}

            {roots.map((root) => (
                <StructureRootPanel
                    key={root.id}
                    root={root}
                    options={optionsFor(root)}
                    busy={busyKey === root.id}
                    error={errors[root.id] ?? null}
                    onSave={saveRoot}
                    onSetPages={setRootPages}
                    onDelete={deleteRoot}
                />
            ))}

            {!loading && !loadError && (
                <Panel title="Add a root" meta="A new section that pages can be placed under">
                    {errors[NEW_ROOT_KEY] && <div className="alert" role="alert">{errors[NEW_ROOT_KEY]}</div>}
                    <StructureRootFields draft={newDraft} onChange={setNewDraft} disabled={busyKey === NEW_ROOT_KEY} />
                    <Button
                        variant="primary"
                        icon={<Plus size={16} />}
                        className={styles.add}
                        onClick={() => void createRoot()}
                        loading={busyKey === NEW_ROOT_KEY}
                        disabled={!newDraft.label.trim() || !newDraft.url.trim()}
                    >
                        Add root
                    </Button>
                </Panel>
            )}
        </Stack>
    );
}
