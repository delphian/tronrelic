'use client';

/**
 * @fileoverview One root of the page structure on the Structure tab: its
 * ordered pages and its settings.
 *
 * The order of the pages here is the order of the cards on the root's landing
 * page, so the list is edited in place: each page can be moved up, moved
 * down, or removed, and a page is added from a picker of every page on the
 * site. Each of those saves at once, because a half-edited order has no
 * meaning worth keeping as a draft. The root's own fields are a small form
 * with its own Save, because an address is typed over several keystrokes.
 *
 * The component makes no requests. The tab passes handlers that save and then
 * hand back the structure, so every panel redraws from one consistent copy.
 */

import { useEffect, useId, useState } from 'react';
import { ArrowDown, ArrowUp, Plus, Save, Trash2, X } from 'lucide-react';
import type { IPageStructureRootInput, IPageStructureRootView, PageStructurePageStatus } from '@/types';
import { Badge } from '../../../../../../../components/ui/Badge';
import type { BadgeTone } from '../../../../../../../components/ui/Badge';
import { Button } from '../../../../../../../components/ui/Button';
import { Field } from '../../../../../../../components/ui/Field';
import { IconButton } from '../../../../../../../components/ui/IconButton';
import { Panel } from '../../../../../../../components/ui/Panel';
import { Select } from '../../../../../../../components/ui/Select';
import { StructureRootFields } from './StructureRootFields';
import type { IStructureRootDraft } from './StructureRootFields';
import styles from './StructureRootPanel.module.scss';

/** A page the admin can add to a root, from the site's whole page list. */
export interface IStructurePageOption {
    /** The page's core content id. */
    id: string;
    /** The page's title. */
    title: string;
    /** The page's current address. */
    slug: string;
    /** Name of the root the page sits under now, or null when it is placed nowhere. */
    placedUnder: string | null;
}

/** How each page status reads on its badge, and the badge's tone. */
const STATUS_BADGES: Record<PageStructurePageStatus, { label: string; tone: BadgeTone }> = {
    served: { label: 'Live', tone: 'success' },
    hidden: { label: 'Not served', tone: 'warning' },
    deleted: { label: 'Deleted', tone: 'danger' }
};

/** Props for {@link StructureRootPanel}. */
interface IStructureRootPanelProps {
    /** The root this panel edits. */
    root: IPageStructureRootView;
    /** Every page that can be added: all pages on the site that are not already under this root. */
    options: IStructurePageOption[];
    /** True while a request for this root is running, which locks its controls. */
    busy: boolean;
    /** The message of the last refused change to this root, shown until the next attempt. */
    error: string | null;
    /** Save the root's fields. */
    onSave: (rootId: string, patch: IPageStructureRootInput) => void;
    /** Replace the root's ordered page list. */
    onSetPages: (rootId: string, pageIds: string[]) => void;
    /** Ask to delete the root; the tab confirms before deleting. */
    onDelete: (root: IPageStructureRootView) => void;
}

/**
 * Copy a root's saved fields into the shape the form edits.
 *
 * @param root - The saved root.
 * @returns The draft the fields start from.
 */
function toDraft(root: IPageStructureRootView): IStructureRootDraft {
    return {
        label: root.label,
        url: root.url,
        description: root.description,
        seoTitle: root.seoTitle,
        servesLandingPage: root.servesLandingPage
    };
}

/**
 * Whether the form holds anything the saved root does not, so Save is offered
 * only when there is something to save.
 *
 * @param draft - The form's values.
 * @param root - The saved root.
 * @returns True when a field differs.
 */
function isChanged(draft: IStructureRootDraft, root: IPageStructureRootView): boolean {
    const saved = toDraft(root);

    return draft.label !== saved.label
        || draft.url !== saved.url
        || draft.description !== saved.description
        || draft.seoTitle !== saved.seoTitle
        || draft.servesLandingPage !== saved.servesLandingPage;
}

/**
 * Draw one root: its header, then its ordered pages with the page picker
 * beside its settings form. The two groups sit side by side on a wide panel
 * and one above the other on a narrow one.
 *
 * @param props - The root, the pages that can be added, and the save handlers.
 * @returns The panel.
 */
export function StructureRootPanel({ root, options, busy, error, onSave, onSetPages, onDelete }: IStructureRootPanelProps) {
    const [draft, setDraft] = useState<IStructureRootDraft>(() => toDraft(root));
    const [pickedId, setPickedId] = useState('');
    const pickerId = useId();
    const pagesHeadingId = useId();
    const settingsHeadingId = useId();

    /**
     * Start the form again from the saved root whenever one of its saved
     * fields changes, so a saved address shows what the backend stored. The
     * effect depends on the five field values and not on the root object,
     * because every change anywhere on the tab replaces that object, and
     * moving a page must not throw away a description the admin is typing.
     */
    useEffect(() => {
        setDraft({
            label: root.label,
            url: root.url,
            description: root.description,
            seoTitle: root.seoTitle,
            servesLandingPage: root.servesLandingPage
        });
    }, [root.label, root.url, root.description, root.seoTitle, root.servesLandingPage]);

    const pageIds = root.pages.map((page) => page.id);
    const pageCount = `${root.pages.length} ${root.pages.length === 1 ? 'page' : 'pages'}`;
    const landing = root.servesLandingPage ? 'serves its landing page' : 'landing page served elsewhere';

    /**
     * Move a page one place up or down the list and save the new order.
     *
     * @param index - The page's current position.
     * @param offset - `-1` to move it up, `1` to move it down.
     */
    const movePage = (index: number, offset: -1 | 1): void => {
        const next = [...pageIds];
        const [moved] = next.splice(index, 1);
        next.splice(index + offset, 0, moved);
        onSetPages(root.id, next);
    };

    /** Add the picked page to the end of the list and clear the picker. */
    const addPage = (): void => {
        if (pickedId) {
            onSetPages(root.id, [...pageIds, pickedId]);
            setPickedId('');
        }
    };

    return (
        <Panel
            title={root.label}
            meta={<><span className={styles.address}>{root.url}</span> · {pageCount} · {landing}</>}
            actions={(
                <IconButton
                    variant="danger"
                    aria-label={`Delete the root ${root.label}`}
                    onClick={() => onDelete(root)}
                    disabled={busy}
                >
                    <Trash2 size={16} />
                </IconButton>
            )}
        >
            {error && <div className="alert" role="alert">{error}</div>}

            <div className={styles.body}>
                <section className={styles.group} aria-labelledby={pagesHeadingId}>
                    <h3 id={pagesHeadingId} className={styles.subheading}>Pages</h3>
                    {root.pages.length === 0 && <p className="text-muted">No pages are placed under this root yet.</p>}
                    {root.pages.length > 0 && (
                        <ol className={styles.pages}>
                            {root.pages.map((page, index) => (
                                <li key={page.id} className={styles.page}>
                                    <span className={styles.page__text}>
                                        <span className={styles.page__title}>{page.title}</span>
                                        <span className={styles.address}>{page.slug}</span>
                                    </span>
                                    <span className={styles.page__status}>
                                        <Badge tone={STATUS_BADGES[page.status].tone} size="sm">
                                            {STATUS_BADGES[page.status].label}
                                        </Badge>
                                    </span>
                                    <span className={styles.page__actions}>
                                        <IconButton
                                            aria-label={`Move ${page.title} up`}
                                            onClick={() => movePage(index, -1)}
                                            disabled={busy || index === 0}
                                        >
                                            <ArrowUp size={16} />
                                        </IconButton>
                                        <IconButton
                                            aria-label={`Move ${page.title} down`}
                                            onClick={() => movePage(index, 1)}
                                            disabled={busy || index === root.pages.length - 1}
                                        >
                                            <ArrowDown size={16} />
                                        </IconButton>
                                        <IconButton
                                            variant="danger"
                                            aria-label={`Remove ${page.title} from ${root.label}`}
                                            onClick={() => onSetPages(root.id, pageIds.filter((id) => id !== page.id))}
                                            disabled={busy}
                                        >
                                            <X size={16} />
                                        </IconButton>
                                    </span>
                                </li>
                            ))}
                        </ol>
                    )}

                    <div className={styles.picker}>
                        <Field label="Add a page" htmlFor={pickerId} className={styles.picker__field}>
                            <Select
                                id={pickerId}
                                className={styles.picker__select}
                                value={pickedId}
                                onChange={(event) => setPickedId(event.target.value)}
                                disabled={busy || options.length === 0}
                            >
                                <option value="">{options.length === 0 ? 'Every page is already here' : 'Choose a page'}</option>
                                {options.map((option) => (
                                    <option key={option.id} value={option.id}>
                                        {option.title} ({option.slug}){option.placedUnder ? `, now under ${option.placedUnder}` : ''}
                                    </option>
                                ))}
                            </Select>
                        </Field>
                        <Button variant="secondary" icon={<Plus size={16} />} onClick={addPage} disabled={busy || !pickedId}>
                            Add
                        </Button>
                    </div>
                </section>

                <section className={styles.group} aria-labelledby={settingsHeadingId}>
                    <h3 id={settingsHeadingId} className={styles.subheading}>Settings</h3>
                    <StructureRootFields draft={draft} onChange={setDraft} disabled={busy} />
                    <Button
                        variant="primary"
                        icon={<Save size={16} />}
                        className={styles.save}
                        onClick={() => onSave(root.id, draft)}
                        loading={busy}
                        disabled={!isChanged(draft, root)}
                    >
                        Save
                    </Button>
                </section>
            </div>
        </Panel>
    );
}
