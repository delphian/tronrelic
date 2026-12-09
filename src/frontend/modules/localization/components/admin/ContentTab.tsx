'use client';

/**
 * @fileoverview Content tab of `/system/localization`.
 *
 * Interface text is translated on the Translations tab, but pages, posts, and
 * other managed content are translated through core's content service, one
 * owner's admin page at a time. This tab lists every translatable item of
 * every type in one place, so an operator can work through what a language
 * still lacks without visiting each owner's page. Types come from the server,
 * so a type that becomes translatable appears here with no change to this file.
 *
 * Pick a type, a language, and a status to narrow the list; each item shows
 * its translation badges, and Translate opens core's translation editor for it
 * in place of the list. Closing the editor reloads the page of items, so the
 * badges show what was just saved.
 *
 * Fetches its own data on mount and on every filter change, as every
 * `/system` manager does.
 *
 * @module modules/localization/components/admin/ContentTab
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { Languages } from 'lucide-react';
import type {
    ContentTranslationFilter,
    IContentTranslationItem,
    IContentTranslationItemPage,
    ITranslatableContentTypeSummary
} from '@/types';
import { Panel } from '../../../../components/ui/Panel';
import { Button } from '../../../../components/ui/Button';
import { Select } from '../../../../components/ui/Select';
import { Field } from '../../../../components/ui/Field';
import { Pagination } from '../../../../components/ui/Pagination';
import { ClientTime } from '../../../../components/ui/ClientTime';
import { Table, Thead, Tbody, Tr, Th, Td } from '../../../../components/ui/Table';
import { useToast } from '../../../../components/ui/ToastProvider';
import { ContentTranslations, getTranslatableTypes, getTranslationItems, TranslationStatusBadges } from '../../../content';
import { listLanguages } from '../../api/client';
import { groupContentLanguages, type IContentLanguageGroups } from '../../lib/groupContentLanguages';
import { pickContentLanguage } from '../../lib/pickContentLanguage';
import { buildContentItemQuery } from '../../lib/buildContentItemQuery';
import styles from './LocalizationAdmin.module.scss';

/**
 * Items per page. Each listed item is described through its type, which can
 * read storage, so the page stays well under the backend's cap.
 */
const PAGE_SIZE = 25;

/** Thousands separators fixed to one locale, so every admin reads the same digits. */
const COUNT = new Intl.NumberFormat('en');

/** The status filter's choices, in the order an operator works through them. */
const STATUS_OPTIONS: ReadonlyArray<{ value: ContentTranslationFilter; label: string }> = [
    { value: 'all', label: 'Any status' },
    { value: 'missing', label: 'Missing' },
    { value: 'stale', label: 'Stale (English changed)' },
    { value: 'draft', label: 'Draft' },
    { value: 'published', label: 'Published' },
    { value: 'proposal', label: 'Proposal waiting' }
];

/** No languages yet, the state before the list loads or when only English exists. */
const NO_LANGUAGES: IContentLanguageGroups = { enabled: [], disabled: [] };

/** The item open in the translation editor, with the type it belongs to. */
interface ITranslatingItem {
    /** The type the item was listed under when Translate was pressed. */
    typeId: string;

    /** The listed item. */
    item: IContentTranslationItem;
}

/**
 * Describe the items on screen and how many match in all, for the panel's
 * header line. When core read only part of the type, the line says so,
 * because the total then falls short of the type picker's item count and the
 * omitted items cannot be reached by paging.
 *
 * @param page - The page shown, counting from 1.
 * @param shown - Items on that page.
 * @param total - Items the filter matched across every page.
 * @param truncated - Whether core left the type's oldest items out of the listing.
 * @returns A phrase such as "26–50 of 61 items".
 */
function describeRange(page: number, shown: number, total: number, truncated: boolean): string {
    const first = (page - 1) * PAGE_SIZE + 1;
    const noun = total === 1 ? 'item' : 'items';
    const range = shown === 0 ? `0 of ${COUNT.format(total)} ${noun}` : `${first}–${first + shown - 1} of ${COUNT.format(total)} ${noun}`;

    return truncated ? `${range} · oldest items left out` : range;
}

/**
 * The Content tab: type, language, and status filters, the paged item list,
 * and core's translation editor for the item being translated.
 *
 * @returns The tab content.
 */
export function ContentTab() {
    const [types, setTypes] = useState<ITranslatableContentTypeSummary[] | null>(null);
    const [typesFailed, setTypesFailed] = useState(false);
    const [languageGroups, setLanguageGroups] = useState<IContentLanguageGroups>(NO_LANGUAGES);
    const [typeId, setTypeId] = useState('');
    const [language, setLanguage] = useState('');
    const [status, setStatus] = useState<ContentTranslationFilter>('all');
    const [page, setPage] = useState(1);
    const [itemPage, setItemPage] = useState<IContentTranslationItemPage | null>(null);
    const [itemsFailed, setItemsFailed] = useState(false);
    const [loading, setLoading] = useState(false);
    const [translating, setTranslating] = useState<ITranslatingItem | null>(null);
    // Numbers each list request so only the newest one's answer is shown, and
    // a slow answer for an earlier filter cannot replace the current list.
    const latestRequest = useRef(0);
    const { push } = useToast();

    /** Show a failure with the backend's message, as the other tabs do. */
    const notify = useCallback((title: string, error: unknown) => {
        push({ tone: 'danger', title, description: error instanceof Error ? error.message : String(error) });
    }, [push]);

    /**
     * Load the content types and languages the filters offer, then choose the
     * first type and the first enabled language. Each is loaded on its own, so
     * a failure of one still leaves the other usable: with no languages the
     * list still shows every item.
     */
    const loadFilters = useCallback(async () => {
        const [typesResult, languagesResult] = await Promise.allSettled([getTranslatableTypes(), listLanguages()]);
        if (languagesResult.status === 'fulfilled') {
            const groups = groupContentLanguages(languagesResult.value);
            setLanguageGroups(groups);
            setLanguage(current => pickContentLanguage(groups, current));
        } else {
            notify('Could not load languages', languagesResult.reason);
        }
        if (typesResult.status === 'fulfilled') {
            const nextTypes = typesResult.value;
            setTypes(nextTypes);
            setTypesFailed(false);
            setTypeId(current => (nextTypes.some(entry => entry.typeId === current) ? current : (nextTypes[0]?.typeId ?? '')));
        } else {
            setTypesFailed(true);
            notify('Could not load content types', typesResult.reason);
        }
    }, [notify]);

    useEffect(
        /** Load the filters once when the tab opens. */
        () => {
            void loadFilters();
        },
        [loadFilters]
    );

    /**
     * Load the current page of items for the current filters.
     *
     * A page chosen before the request can lie past the end of the results by
     * the time the answer arrives, because a translation saved in the editor
     * can take an item out of a status filter. The pager hides itself once
     * the rest fits one page, so showing that empty page would strand the
     * remaining items; the loader moves to the last page that exists instead.
     *
     * A failure clears the list rather than leaving the previous filter's
     * items under the new filter's controls.
     */
    const loadItems = useCallback(async () => {
        if (typeId !== '') {
            const request = ++latestRequest.current;
            setLoading(true);
            try {
                const result = await getTranslationItems(buildContentItemQuery(typeId, language, status, page, PAGE_SIZE));
                if (request === latestRequest.current) {
                    const lastPage = Math.max(1, Math.ceil(result.total / PAGE_SIZE));
                    if (result.items.length === 0 && page > lastPage) {
                        setPage(lastPage);
                    } else {
                        setItemPage(result);
                        setItemsFailed(false);
                    }
                }
            } catch (error) {
                if (request === latestRequest.current) {
                    setItemPage(null);
                    setItemsFailed(true);
                    notify('Could not load content', error);
                }
            } finally {
                if (request === latestRequest.current) {
                    setLoading(false);
                }
            }
        }
    }, [language, notify, page, status, typeId]);

    useEffect(
        /** Reload the list whenever the type, language, status, or page changes. */
        () => {
            void loadItems();
        },
        [loadItems]
    );

    /**
     * Return from the editor to the list and reload the page shown, so the
     * item's badges reflect what was saved.
     */
    const handleCloseEditor = useCallback(() => {
        setTranslating(null);
        void loadItems();
    }, [loadItems]);

    const allLanguages = [...languageGroups.enabled, ...languageGroups.disabled];
    const languageName = allLanguages.find(entry => entry.code === language)?.name ?? language;
    // With no language chosen the backend lists every item, so the status
    // picker shows that rather than a filter it cannot apply.
    const shownStatus: ContentTranslationFilter = language === '' ? 'all' : status;

    let body: ReactNode;
    if (types === null) {
        body = (
            <div className={styles.placeholder}>
                {typesFailed ? 'The content types could not be loaded.' : 'Loading content types…'}
            </div>
        );
    } else if (types.length === 0) {
        body = (
            <div className={styles.placeholder}>
                No content type is translatable yet. A type appears here once its owner makes it translatable.
            </div>
        );
    } else {
        let list: ReactNode;
        if (itemPage === null) {
            list = (
                <div className={styles.placeholder}>
                    {itemsFailed && !loading ? 'The items could not be loaded.' : 'Loading items…'}
                </div>
            );
        } else if (itemPage.items.length === 0) {
            list = (
                <div className={styles.placeholder}>
                    {shownStatus === 'all'
                        ? 'This content type has no items yet.'
                        : `No items of this type match this status in ${languageName}.`}
                </div>
            );
        } else {
            // The rows on screen belong to the type the displayed page was
            // fetched for, which is not the selected type while a switch to
            // another type is still loading. Translate binds to the page's own
            // type, so the editor always receives a type and a content id that
            // belong together.
            const listedTypeId = itemPage.typeId;

            // The badges sit under the title, where the shared badge row is
            // designed to go, and the table is the panel's last child so
            // `flush` runs it to the card's edges. On a phone each item stacks
            // into an entry led by its title.
            list = (
                <Table variant="compact" flush stackAt="mobile">
                    <Thead>
                        <Tr>
                            <Th scope="col" width="expand">Item</Th>
                            <Th scope="col" width="shrink">Updated</Th>
                            <Th scope="col" width="shrink"><span className={styles.visually_hidden}>Actions</span></Th>
                        </Tr>
                    </Thead>
                    <Tbody>
                        {itemPage.items.map(item => (
                            <Tr key={item.contentId}>
                                <Td>
                                    <div className={styles.item_cell}>
                                        <div className={styles.cell_inline}>
                                            <span className={styles.cell_primary}>{item.title}</span>
                                            {item.publicPath && (
                                                <Link href={item.publicPath} className={styles.item_path} target="_blank">
                                                    {item.publicPath}
                                                </Link>
                                            )}
                                        </div>
                                        <TranslationStatusBadges statuses={item.statuses} />
                                    </div>
                                </Td>
                                <Td muted label="Updated">
                                    <ClientTime date={item.updatedAt} format="short" />
                                </Td>
                                <Td>
                                    <div className={styles.actions}>
                                        <Button
                                            variant="ghost"
                                            size="xs"
                                            icon={<Languages size={14} aria-hidden="true" />}
                                            onClick={() => setTranslating({ typeId: listedTypeId, item })}
                                            aria-label={`Translate ${item.title}`}
                                        >
                                            Translate
                                        </Button>
                                    </div>
                                </Td>
                            </Tr>
                        ))}
                    </Tbody>
                </Table>
            );
        }

        body = (
            <>
                <div className={styles.labelled_filters}>
                    <Field label="Content type" className={styles.form_field}>
                        <Select
                            value={typeId}
                            onChange={event => { setTypeId(event.target.value); setPage(1); }}
                        >
                            {types.map(entry => (
                                <option key={entry.typeId} value={entry.typeId}>
                                    {entry.label} ({COUNT.format(entry.itemCount)})
                                </option>
                            ))}
                        </Select>
                    </Field>
                    <Field label="Language" className={styles.form_field}>
                        <Select
                            value={language}
                            disabled={allLanguages.length === 0}
                            onChange={event => { setLanguage(event.target.value); setPage(1); }}
                        >
                            {allLanguages.length === 0 && <option value="">No languages yet</option>}
                            {languageGroups.enabled.length > 0 && (
                                <optgroup label="Enabled">
                                    {languageGroups.enabled.map(entry => (
                                        <option key={entry.code} value={entry.code}>{entry.name} ({entry.code})</option>
                                    ))}
                                </optgroup>
                            )}
                            {languageGroups.disabled.length > 0 && (
                                <optgroup label="Not enabled yet">
                                    {languageGroups.disabled.map(entry => (
                                        <option key={entry.code} value={entry.code}>{entry.name} ({entry.code})</option>
                                    ))}
                                </optgroup>
                            )}
                        </Select>
                    </Field>
                    <Field label="Status" className={styles.form_field}>
                        <Select
                            value={shownStatus}
                            disabled={language === ''}
                            title={language === '' ? 'Add a language on the Languages tab to filter by status' : undefined}
                            onChange={event => { setStatus(event.target.value as ContentTranslationFilter); setPage(1); }}
                        >
                            {STATUS_OPTIONS.map(option => (
                                <option key={option.value} value={option.value}>{option.label}</option>
                            ))}
                        </Select>
                    </Field>
                </div>
                {list}
            </>
        );
    }

    let content: ReactNode;
    if (translating) {
        // Core's editor for every translatable type. No preview renderer is
        // passed: each type renders its Markdown its own way, and core has no
        // renderer shared by every type, so the editor offers no preview here.
        content = (
            <ContentTranslations
                typeId={translating.typeId}
                contentId={translating.item.contentId}
                title={translating.item.title}
                publicPath={translating.item.publicPath}
                onClose={handleCloseEditor}
            />
        );
    } else {
        content = (
            <Panel
                title="Content"
                meta={itemPage && types && types.length > 0
                    ? (loading ? 'Loading…' : describeRange(page, itemPage.items.length, itemPage.total, itemPage.truncated))
                    : undefined}
                actions={itemPage && (
                    <Pagination total={itemPage.total} pageSize={PAGE_SIZE} currentPage={page} siblingCount={0} onPageChange={setPage} />
                )}
            >
                {body}
            </Panel>
        );
    }

    return content;
}
