'use client';

/**
 * @fileoverview Management table for address tags: search, create, inline
 * rename, expiry, and delete over the admin API client.
 *
 * A thin UI over the central AddressTagService — every action maps 1:1 to a
 * service method through `/api/admin/system/address-tags/*`. Like every other
 * /system manager, it fetches its own admin endpoint on mount rather than
 * SSR-seeding: the SSR + Live Updates mandate covers public-facing content,
 * and admin surfaces are exempt by the /system dashboard convention. The
 * surrounding /system layout gates access for UX while the backend
 * `requireAdmin` middleware is the trust boundary.
 *
 * One row is one *address*, listing every tag attached to it. That grouping is
 * done server-side by `searchAddresses` rather than here, because paging has to
 * advance by address: grouping a page of flat assignments locally would split
 * any address whose tags straddle the page boundary, rendering it as two rows
 * with partial tag lists.
 *
 * Pagination deliberately derives its offset from the number of rows already
 * on screen instead of a running counter, which would have to be corrected by
 * hand after every mutation and drifts the moment anyone forgets. The rendered
 * rows are the fetched prefix of the result set by construction, so their count
 * is always the right offset. Every mutation refreshes from the committed query
 * rather than patching rows in place, which keeps that identity true — see
 * `handleDelete` for why a local edit cannot safely stand in for a refetch.
 *
 * `TagSummaryPanel` sits above the table and is driven from here rather than
 * holding its own filter, because the two views describe the same query: the
 * panel's highlighted row and the table's rows must always agree on what is
 * being looked at, and they only can if one component owns the search term.
 */

import { useCallback, useEffect, useState } from 'react';
import { ADDRESS_TAG_MAX_EXPIRY_DAYS, getAddressTagExpiresAt } from '@/types';
import { Plus, Pencil, Trash2, Check, X, Search } from 'lucide-react';
import { Stack } from '../../../../../../components/layout';
import { Card } from '../../../../../../components/ui/Card';
import { Button } from '../../../../../../components/ui/Button';
import { IconButton } from '../../../../../../components/ui/IconButton';
import { Input } from '../../../../../../components/ui/Input';
import { Table, Thead, Tbody, Tr, Th, Td } from '../../../../../../components/ui/Table';
import { ClientTime } from '../../../../../../components/ui/ClientTime';
import { TronAddress } from '../../../../../../components/ui/TronAddress';
import { AddressSelector } from '../../../../../../components/ui/AddressSelector';
import { ConfirmDialog } from '../../../../../../components/ui/ConfirmDialog';
import { useToast } from '../../../../../../components/ui/ToastProvider';
import { useModal } from '../../../../../../components/ui/ModalProvider';
import {
    createTags,
    deleteTags,
    deleteTagsByTag,
    invalidateAddressTags,
    searchAddresses,
    updateTags,
    type IAddressTagGroupView,
    type IAddressTagView
} from '../../../../../../modules/address-tags';
import { TagSummaryPanel } from './TagSummaryPanel';
import styles from './page.module.scss';

const PAGE_SIZE = 50;

/**
 * Stable identity for one assignment, used for edit and busy state keys. Rows
 * are addresses, but those two states still track a single tag: an admin
 * renames one tag at a time even when its row holds a dozen.
 */
function tagKey(item: { address: string; tag: string }): string {
    return `${item.address} ${item.tag}`;
}

/** One day in milliseconds, for showing how many days a tag has left. */
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Read an expiry field, where blank means the tag never expires.
 *
 * @param text - The field's contents.
 * @returns The number of days, null for never, or undefined when the text is
 *          not a whole number the service would accept.
 */
function parseExpiryDays(text: string): number | null | undefined {
    const trimmed = text.trim();
    const days = Number(trimmed);
    let result: number | null | undefined;
    if (trimmed === '') {
        result = null;
    } else if (Number.isInteger(days) && days >= 1 && days <= ADDRESS_TAG_MAX_EXPIRY_DAYS) {
        result = days;
    }
    return result;
}

/**
 * The days a tag has left, as the edit field shows them. The field means "from
 * today", so showing the days left rather than the original lifetime lets an
 * admin save other changes without renewing the tag by accident. Reads the
 * clock, so call it from an event handler and never during render.
 *
 * @param item - The assignment about to be edited.
 * @returns The days left, at least 1, or blank when the tag never expires.
 */
function daysLeftText(item: IAddressTagView): string {
    let text = '';
    if (item.manualExpiry) {
        const expiresAt = getAddressTagExpiresAt(item.manualExpiry.observedAt, item.manualExpiry.expiresAfterDays);
        text = String(Math.max(1, Math.ceil((expiresAt.getTime() - Date.now()) / DAY_MS)));
    }
    return text;
}

/**
 * The full management surface: create form, search bar, and the paged table of
 * tagged addresses with per-tag inline rename and expiry, and confirmed delete.
 */
export function AddressTagsManager() {
    const [groups, setGroups] = useState<IAddressTagGroupView[]>([]);
    const [search, setSearch] = useState('');
    const [committedSearch, setCommittedSearch] = useState('');
    const [loading, setLoading] = useState(true);
    const [hasMore, setHasMore] = useState(false);
    const [busyKey, setBusyKey] = useState<string | null>(null);
    const [editKey, setEditKey] = useState<string | null>(null);
    const [editValue, setEditValue] = useState('');
    // The expiry field and what it held when editing began. Only a changed
    // field is saved, because saving a number counts it from today.
    const [editExpiry, setEditExpiry] = useState('');
    const [initialEditExpiry, setInitialEditExpiry] = useState('');
    // Null rather than '' because AddressSelector only ever hands back a
    // validated address or nothing — there is no partial value to hold.
    const [newAddress, setNewAddress] = useState<string | null>(null);
    const [newTags, setNewTags] = useState('');
    const [newExpiry, setNewExpiry] = useState('');
    const [creating, setCreating] = useState(false);
    // Bumped after every successful mutation so the summary panel refetches
    // its counts. The panel derives them from the same documents this table
    // edits, so a create or delete that did not signal it would leave the
    // vocabulary list describing the collection as it was before the change.
    const [summaryToken, setSummaryToken] = useState(0);
    const { push } = useToast();
    const { open, close } = useModal();

    /**
     * Toast helper mapping a thrown error (or success text) onto the toast
     * provider's `{ tone, title, description }` shape.
     */
    const notify = useCallback((tone: 'success' | 'danger', title: string, error?: unknown) => {
        push({
            tone,
            title,
            description: error ? (error instanceof Error ? error.message : String(error)) : undefined
        });
    }, [push]);

    /**
     * Load one page of tagged addresses for the current search/offset. Requests
     * one extra address so "Load more" only shows when a next page exists. A
     * fresh (non-append) load commits `nextSearch` so "Load more" paginates the
     * query that produced the visible rows rather than the live draft input,
     * preventing two unrelated result sets from being mixed. Clearing `loading`
     * in `finally` retires the first-fetch placeholder even when the request
     * fails, so a failed initial load falls through to the empty state rather
     * than spinning forever.
     *
     * @param nextSearch - Query to run; committed as the pagination anchor on a
     *                     non-append load so later pages cannot drift onto a
     *                     different, unsubmitted filter.
     * @param nextSkip - Address offset to request. Callers derive this from
     *                   `groups.length` rather than a running counter so removed
     *                   rows cannot desynchronise the next page.
     * @param append - True to extend the visible page ("Load more"), false to
     *                 replace it (initial load, search, post-mutation refresh).
     */
    const load = useCallback(async (nextSearch: string, nextSkip: number, append: boolean) => {
        try {
            const page = await searchAddresses({
                search: nextSearch || undefined,
                limit: PAGE_SIZE + 1,
                skip: nextSkip
            });
            const visible = page.slice(0, PAGE_SIZE);
            setHasMore(page.length > PAGE_SIZE);
            setGroups((current) => (append ? [...current, ...visible] : visible));
            if (!append) {
                setCommittedSearch(nextSearch);
            }
        } catch (error) {
            notify('danger', 'Failed to load address tags', error);
        } finally {
            setLoading(false);
        }
    }, [notify]);

    useEffect(() => {
        void load('', 0, false);
    }, [load]);

    /**
     * Re-run the search from offset zero — triggered by the search form.
     */
    const runSearch = useCallback(async () => {
        await load(search, 0, false);
    }, [load, search]);

    /**
     * Tell the summary panel its counts are stale. Called after every mutation
     * rather than only after create and delete, because a rename moves an
     * address between two tags and so changes both of their counts.
     */
    const refreshSummary = useCallback(() => {
        setSummaryToken((current) => current + 1);
    }, []);

    /**
     * Apply a tag chosen in the summary panel as the table's filter, or clear
     * the filter when passed null.
     *
     * The search input is updated as well as the query, so the box always shows
     * what the visible rows were actually filtered by. Leaving the two out of
     * step would make the next manual search read as a change to a term the
     * operator never typed.
     */
    const handleSelectTag = useCallback(async (tag: string | null) => {
        const nextSearch = tag ?? '';
        setSearch(nextSearch);
        await load(nextSearch, 0, false);
    }, [load]);

    /**
     * Create assignments from the form: one address, comma-separated tags.
     * Refreshes from the committed query rather than the live input so adding a
     * tag cannot silently swap the table onto a filter the admin never
     * submitted — which would hide the row they just created. A blank expiry is
     * left out of the request rather than sent as "never", so adding a tag
     * that is already there cannot remove the expiry it has.
     */
    const handleCreate = useCallback(async () => {
        const address = newAddress;
        const tags = newTags.split(',').map((tag) => tag.trim()).filter((tag) => tag.length > 0);
        if (!address || tags.length === 0) {
            notify('danger', 'Select an address and enter at least one tag');
            return;
        }
        const expiresAfterDays = parseExpiryDays(newExpiry);
        if (expiresAfterDays === undefined) {
            notify('danger', `Expiry must be a whole number of days from 1 to ${ADDRESS_TAG_MAX_EXPIRY_DAYS}, or blank for never`);
            return;
        }
        setCreating(true);
        try {
            await createTags(tags.map((tag) => ({ address, tag, ...(expiresAfterDays === null ? {} : { expiresAfterDays }) })));
            // Every address chip on the page reads its tooltip tags from the
            // shared module cache, which only re-reads on invalidation — without
            // this, they keep their pre-mutation list for the rest of the session.
            invalidateAddressTags(address);
            notify('success', `Added ${tags.length} tag${tags.length > 1 ? 's' : ''}`);
            setNewAddress(null);
            setNewTags('');
            setNewExpiry('');
            refreshSummary();
            await load(committedSearch, 0, false);
        } catch (error) {
            notify('danger', 'Failed to create tags', error);
        } finally {
            setCreating(false);
        }
    }, [committedSearch, load, newAddress, newExpiry, newTags, notify, refreshSummary]);

    /**
     * Commit the inline edit of one tag: its name, its expiry, or both.
     * Refreshes from the committed query for the same reason as creation: the
     * edited tag must stay visible under the filter the admin is actually
     * looking at. The rename goes first, so the expiry is set on the name the
     * tag ends up with.
     */
    const handleSaveEdit = useCallback(async (item: IAddressTagView) => {
        const newTag = editValue.trim() || item.tag;
        const renamed = newTag !== item.tag;
        const expiryEdited = editExpiry.trim() !== initialEditExpiry;
        if (!renamed && !expiryEdited) {
            setEditKey(null);
            return;
        }
        const expiresAfterDays = parseExpiryDays(editExpiry);
        if (expiryEdited && expiresAfterDays === undefined) {
            notify('danger', `Expiry must be a whole number of days from 1 to ${ADDRESS_TAG_MAX_EXPIRY_DAYS}, or blank for never`);
            return;
        }
        setBusyKey(tagKey(item));
        try {
            if (renamed) {
                await updateTags([{ address: item.address, oldTag: item.tag, newTag }]);
            }
            if (expiryEdited) {
                await createTags([{ address: item.address, tag: newTag, expiresAfterDays }]);
            }
            notify('success', renamed ? `Renamed '${item.tag}' to '${newTag}'` : `Updated the expiry of '${newTag}'`);
            setEditKey(null);
        } catch (error) {
            notify('danger', 'Failed to save tag', error);
        } finally {
            // Refreshed after a failure too: the rename may have been saved
            // before the expiry was refused, and the table must show that.
            invalidateAddressTags(item.address);
            refreshSummary();
            await load(committedSearch, 0, false);
            setBusyKey(null);
        }
    }, [committedSearch, editExpiry, editValue, initialEditExpiry, load, notify, refreshSummary]);

    /**
     * Delete one tag after modal confirmation, then refresh from the committed
     * query exactly as create and rename do.
     *
     * A local splice is not sufficient, because the server decides three things
     * this component cannot cheaply re-derive. It recomputes a row's "Updated"
     * value as the latest timestamp among the tags that remain, so a local
     * removal would leave the deleted tag's timestamp on screen. It also matches
     * an address when either its own text *or* any of its tags contains the
     * search term, while still returning that address's full tag list — so
     * deleting the only tag that matched can drop the whole row from the result
     * set even though the address still has other tags. Keeping such a row would
     * both show a non-matching address and inflate `groups.length`, which is the
     * offset "Load more" pages from, silently skipping one unseen address.
     */
    const handleDelete = useCallback((item: IAddressTagView) => {
        const modalId = `address-tag-delete-${tagKey(item)}`;
        open({
            id: modalId,
            title: 'Delete address tag',
            size: 'sm',
            content: (
                <ConfirmDialog
                    label={`tag '${item.tag}'`}
                    message={`Remove tag '${item.tag}' from ${item.address}?`}
                    onCancel={() => close(modalId)}
                    onConfirm={async () => {
                        try {
                            await deleteTags([{ address: item.address, tag: item.tag }]);
                            invalidateAddressTags(item.address);
                            notify('success', `Removed '${item.tag}'`);
                            refreshSummary();
                            await load(committedSearch, 0, false);
                        } catch (error) {
                            notify('danger', 'Failed to delete tag', error);
                        } finally {
                            close(modalId);
                        }
                    }}
                />
            )
        });
    }, [close, committedSearch, load, notify, open, refreshSummary]);

    /**
     * Retire one tag from every address carrying it, after modal confirmation.
     *
     * The server finds the pairs and removes them in one audited call, so the
     * page never has to collect addresses and send them in batches. The result
     * names every address touched, and each one is invalidated so the chips
     * showing it drop the tag now rather than on the next full load. The table
     * is refreshed from the committed query rather than cleared: when a
     * machine source also asserts the tag on some addresses, those keep it,
     * and the operator should see what remains under the filter they chose.
     *
     * @param tag - The tag to remove everywhere.
     * @param addresses - How many addresses the summary reported carrying it,
     *                    quoted in the confirmation so the operator sees the
     *                    size of the action before taking it.
     */
    const handleDeleteTagEverywhere = useCallback((tag: string, addresses: number) => {
        const modalId = `address-tag-delete-everywhere-${tag}`;
        open({
            id: modalId,
            title: 'Delete tag everywhere',
            size: 'sm',
            content: (
                <ConfirmDialog
                    label={`tag '${tag}' from every address`}
                    message={
                        `Remove tag '${tag}' from all ${addresses.toLocaleString()} addresses that carry it? `
                        + 'Only the admin claim is removed: an address a machine source also tags keeps that '
                        + 'source\'s claim. This action cannot be undone.'
                    }
                    confirmLabel="Delete everywhere"
                    onCancel={() => close(modalId)}
                    onConfirm={async () => {
                        try {
                            const result = await deleteTagsByTag([tag]);
                            result.addresses.forEach((address) => invalidateAddressTags(address));
                            // A pair a live machine source also asserts keeps the tag even
                            // though its admin claim was cleared, and the service counts
                            // that pair in `deleted`. Only `retained` reports liveness after
                            // the write, so the removed figure is `matched` minus `retained`.
                            const kept = result.retained;
                            const removed = result.matched - kept;
                            notify(
                                'success',
                                kept > 0
                                    ? `Removed '${tag}' from ${removed} addresses; ${kept} kept it through a machine source`
                                    : `Removed '${tag}' from ${removed} addresses`
                            );
                            refreshSummary();
                            await load(committedSearch, 0, false);
                        } catch (error) {
                            notify('danger', 'Failed to delete tag everywhere', error);
                        } finally {
                            close(modalId);
                        }
                    }}
                />
            )
        });
    }, [close, committedSearch, load, notify, open, refreshSummary]);

    /**
     * Render one tag as a chip carrying its own edit and delete affordances,
     * swapping to inputs with save/cancel while that chip is being edited. The
     * expiry field appears only on a hand-added tag, because saving an expiry
     * on a machine source's tag would add a hand claim nobody asked for.
     * Actions live on the chip rather than in a row-level column because a row
     * now holds many tags, and a single action column could not say which one
     * it acts on. They are borderless icon buttons, which stay muted until
     * hovered, because a bordered button pair on every chip made each row
     * taller and repeated a red delete control down the whole table.
     *
     * @param item - The assignment this chip represents.
     * @returns The chip element for its address row's tag cell.
     */
    const renderTagChip = useCallback((item: IAddressTagView) => {
        const key = tagKey(item);
        const editing = editKey === key;
        const busy = busyKey === key;
        return (
            <span key={key} className="chip">
                {editing ? (
                    <>
                        <Input
                            value={editValue}
                            onChange={(event) => setEditValue(event.target.value)}
                            aria-label={`New name for tag ${item.tag}`}
                            size="sm"
                            className={styles.tag_input}
                            autoFocus
                        />
                        {item.manual && (
                            <Input
                                type="number"
                                min={1}
                                max={ADDRESS_TAG_MAX_EXPIRY_DAYS}
                                value={editExpiry}
                                onChange={(event) => setEditExpiry(event.target.value)}
                                placeholder="Never expires"
                                title="Days from today until this tag expires. Blank means never."
                                aria-label={`Days from today until tag ${item.tag} expires, blank for never`}
                                size="sm"
                                className={styles.expiry_input}
                            />
                        )}
                        <IconButton
                            variant="primary"
                            size="xs"
                            onClick={() => void handleSaveEdit(item)}
                            disabled={busy}
                            aria-label={`Save changes to tag ${item.tag}`}
                            title="Save"
                        >
                            <Check size={14} />
                        </IconButton>
                        <IconButton
                            size="xs"
                            onClick={() => setEditKey(null)}
                            disabled={busy}
                            aria-label={`Cancel changes to tag ${item.tag}`}
                            title="Cancel"
                        >
                            <X size={14} />
                        </IconButton>
                    </>
                ) : (
                    <>
                        <span className={styles.tag_text}>{item.tag}</span>
                        {item.manualExpiry && (
                            <span className={styles.tag_expiry}>
                                expires{' '}
                                <ClientTime
                                    date={getAddressTagExpiresAt(item.manualExpiry.observedAt, item.manualExpiry.expiresAfterDays)}
                                    format="date"
                                />
                            </span>
                        )}
                        <IconButton
                            size="xs"
                            onClick={() => {
                                const daysLeft = daysLeftText(item);
                                setEditKey(key);
                                setEditValue(item.tag);
                                setEditExpiry(daysLeft);
                                setInitialEditExpiry(daysLeft);
                            }}
                            aria-label={`Edit tag ${item.tag}`}
                            title="Edit"
                        >
                            <Pencil size={14} />
                        </IconButton>
                        <IconButton
                            variant="danger"
                            size="xs"
                            onClick={() => handleDelete(item)}
                            aria-label={`Delete tag ${item.tag}`}
                            title="Delete"
                        >
                            <Trash2 size={14} />
                        </IconButton>
                    </>
                )}
            </span>
        );
    }, [busyKey, editExpiry, editKey, editValue, handleDelete, handleSaveEdit]);

    return (
        <Stack gap="lg">
            <Card>
                <div className={styles.create_form}>
                    <div className={styles.address_input}>
                        <AddressSelector
                            value={newAddress}
                            onChange={setNewAddress}
                            disabled={creating}
                            aria-label="TRON address to tag"
                        />
                    </div>
                    <Input
                        value={newTags}
                        onChange={(event) => setNewTags(event.target.value)}
                        placeholder="Tags (comma-separated)"
                        aria-label="Tags, comma separated"
                        className={styles.tags_input}
                    />
                    <Input
                        type="number"
                        min={1}
                        max={ADDRESS_TAG_MAX_EXPIRY_DAYS}
                        value={newExpiry}
                        onChange={(event) => setNewExpiry(event.target.value)}
                        placeholder="Never expires"
                        title="Days until these tags expire. Blank means never."
                        aria-label="Days until these tags expire, blank for never"
                        className={styles.expiry_input}
                    />
                    <Button variant="primary" onClick={handleCreate} disabled={creating}>
                        <Plus size={18} /> Add tags
                    </Button>
                </div>
            </Card>

            {/* Above the table, not on a tab of its own: the panel's rows are
              * how an operator picks the filter the table then applies, so the
              * counts and the rows they lead to have to be visible together. */}
            <TagSummaryPanel
                activeTag={committedSearch || null}
                onSelectTag={(tag) => void handleSelectTag(tag)}
                onDeleteTag={handleDeleteTagEverywhere}
                reloadToken={summaryToken}
            />

            <Card>
                <Stack gap="md">
                    <form
                        className={styles.search_form}
                        onSubmit={(event) => {
                            event.preventDefault();
                            void runSearch();
                        }}
                    >
                        <Input
                            value={search}
                            onChange={(event) => setSearch(event.target.value)}
                            placeholder="Search by address or tag"
                            aria-label="Search address tags"
                            className={styles.search_input}
                        />
                        <Button variant="secondary" type="submit">
                            <Search size={18} /> Search
                        </Button>
                    </form>

                    {groups.length === 0 ? (
                        <div className={styles.placeholder}>
                            {loading ? 'Loading address tags…' : 'No address tags found.'}
                        </div>
                    ) : (
                        /* Three columns fit a tablet; on a phone each address
                           stacks into an entry headed by the address itself. */
                        <Table stackAt="mobile">
                            <Thead>
                                <Tr>
                                    <Th width="shrink">Address</Th>
                                    <Th>Tags</Th>
                                    <Th width="shrink">Updated</Th>
                                </Tr>
                            </Thead>
                            <Tbody>
                                {groups.map((group) => (
                                    <Tr key={group.address}>
                                        <Td>
                                            <TronAddress address={group.address} />
                                        </Td>
                                        <Td label="Tags">
                                            <div className={styles.tag_list}>
                                                {group.tags.map((item) => renderTagChip(item))}
                                            </div>
                                        </Td>
                                        <Td label="Updated">
                                            <ClientTime date={group.updatedAt} format="short" />
                                        </Td>
                                    </Tr>
                                ))}
                            </Tbody>
                        </Table>
                    )}

                    {hasMore && (
                        <Button
                            variant="secondary"
                            onClick={() => void load(committedSearch, groups.length, true)}
                        >
                            Load more
                        </Button>
                    )}
                </Stack>
            </Card>
        </Stack>
    );
}
