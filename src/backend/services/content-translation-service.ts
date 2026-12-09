/**
 * @fileoverview Translations of managed content — the workflow every
 * translatable content type shares, reached as `IContentService.translations()`.
 *
 * Why it exists: core runs the translation workflow — the stale check, the AI
 * Suggest request, the editor, the localization page's list of every
 * translatable item, and the list of translated addresses — once for every
 * type whose registration sets `translation`, so no content type needs its
 * own copy.
 *
 * Storage is split the same way it is for the items themselves. Core keeps the
 * state of each translation — published, the fingerprint of the English text
 * it was written against, who changed it and when, and soft deletion — in its
 * own `content_translations` collection. The content type keeps the translated
 * text in its own collection and reads and writes it through its
 * `ITranslatableContentType` methods. Core never writes the type's collection
 * and never stores the type's text.
 *
 * A curator's save is not reviewed: it is live at once. Anyone else may only
 * propose a translation, which is held in the curation queue under the
 * `core:content-translation` binding until a curator approves it. Core keeps
 * each proposal's review state in `content_translation_proposals`, and the
 * proposed text waits beside the served text in the type's own collection.
 * Every write runs the `content.before*` veto hooks with `language` set, so a
 * rule over all content covers translations too.
 *
 * @see ../../../docs/system/system-content.md — the translations section.
 * @module backend/services/content-translation-service
 */

import { createHash, randomUUID } from 'node:crypto';
import type {
    ContentCurationState,
    ContentTranslationFilter,
    HookDescriptor,
    IContent,
    IContentActor,
    IContentChangeSet,
    IContentDescriptor,
    IContentService,
    IContentTranslation,
    IContentTranslationContext,
    IContentTranslationItem,
    IContentTranslationItemPage,
    IContentTranslationItemQuery,
    IContentTranslationOverview,
    IContentTranslationProgress,
    IContentTranslationProposal,
    IContentTranslationProposalInput,
    IContentTranslationProposalOutcome,
    IContentTranslationService,
    IContentTranslationSettings,
    IContentTranslationStatus,
    IContentTranslationSuggestion,
    IContentTranslationWrite,
    IContentWriteContext,
    ICurationItem,
    ICurationService,
    IDatabaseService,
    IHookRegistry,
    IManagedContentType,
    IPublicLocalizedRoute,
    IServedContentTranslation,
    ISystemLogService,
    ITranslatableContentType,
    ITranslatableContentTypeSummary,
    ITranslatableField,
    ITranslationProposals,
    ITranslationValueRecord,
    ITranslationValueStore,
    TranslationValues
} from '@/types';
import {
    DEFAULT_LANGUAGE,
    LANGUAGE_CODE_PATTERN,
    MAX_CONTENT_TRANSLATION_PAGE_SIZE,
    MAX_TRANSLATION_STATUS_IDS
} from '@/types';
import { HOOKS } from '../hooks/registry.js';
import { buildContentChangeSet } from './buildContentChangeSet.js';
import { ContentError } from './content-error.js';
import { runContentVeto } from './content-veto.js';
import { ContentTranslationStore } from './content-translation-store.js';
import type { ContentTranslationSettingsService } from './content-translation-settings.js';
import type { ContentTranslationSuggestionService } from './content-translation-suggestion.js';
import { CONTENT_TRANSLATION_CURATION_TYPE_ID } from './content-translation-curation.js';
import { ContentTranslationInputError, ContentTranslationProviderError } from './content-translation-errors.js';
import { findTranslationMismatches } from './findTranslationMismatches.js';

/** Core collection holding the state of every translation. */
export const CONTENT_TRANSLATIONS_COLLECTION = 'content_translations';

/** Core collection holding the review state of every proposed translation. */
export const CONTENT_TRANSLATION_PROPOSALS_COLLECTION = 'content_translation_proposals';

/**
 * Decider recorded when a newer proposal replaces an older one and the older
 * one's queue item is closed, so History separates it from a curator's reject.
 */
const SUPERSEDED_DECIDER = 'system:translation-superseded';

/**
 * Characters that make a path a route pattern in the localization snapshot.
 * A path holding one of them would cover addresses the item is not served at.
 */
const ROUTE_PATTERN_CHARACTERS = /[:*\s]/;

/**
 * Most live items of one type that a Content tab listing or a language summary
 * reads. `list` orders items by creation, so every listing reads the type's
 * items to sort them by last change, and a status filter or a summary also
 * reads the English text of each translated one for the stale check. The cap
 * keeps one admin request bounded. It sits far above the size of any
 * translatable type today, whose items number in the hundreds at most. A type
 * holding more is judged by its most recently created items, and a warning is
 * logged so the shortfall is visible.
 */
export const MAX_CONTENT_TRANSLATION_SCAN = 2000;

/**
 * Rows asked of `IContentService.list` per call while scanning a type. It is
 * the most `list` returns in one call; the scan keeps reading until it has
 * every row it wants, so a smaller cap in `list` only costs extra calls.
 */
const SCAN_BATCH_SIZE = 500;

/** Items per Content tab page when the caller names no `limit`. */
const DEFAULT_CONTENT_TRANSLATION_PAGE_SIZE = 50;

/** Every status filter the Content tab offers, for checking a caller's value. */
const CONTENT_TRANSLATION_FILTERS: ReadonlyArray<ContentTranslationFilter> = ['all', 'missing', 'stale', 'draft', 'published', 'proposal'];

/**
 * The state of an item's translation into one language. Every item is in
 * exactly one, which is what lets a language's counts add up to its items.
 */
type TranslationState = Exclude<ContentTranslationFilter, 'all' | 'proposal'>;

/** The field of a language's progress each translation state is counted in. */
const PROGRESS_FIELD: Record<TranslationState, 'published' | 'stale' | 'drafts' | 'missing'> = {
    published: 'published',
    stale: 'stale',
    draft: 'drafts',
    missing: 'missing'
};

/**
 * Accept only an exact, root-relative path from a type's `listPublicPaths`,
 * because a path holding a route pattern character would cover addresses the
 * item is not served at.
 */
function isExactPublicPath(path: string): boolean {
    return path.startsWith('/') && !ROUTE_PATTERN_CHARACTERS.test(path);
}

/**
 * Order core rows most recently changed first, as the Content tab lists them.
 * Rows changed in the same millisecond fall back to their id, so paging with
 * an offset neither repeats nor skips a row between requests.
 *
 * @param a - One core row.
 * @param b - The other core row.
 * @returns A negative number when `a` comes first, positive when `b` does.
 */
function byMostRecentlyChanged(a: IContent, b: IContent): number {
    const difference = new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
    let order = difference;
    if (difference === 0) {
        order = a.id < b.id ? 1 : (a.id > b.id ? -1 : 0);
    }

    return order;
}

/**
 * Place an item's translation into one language in exactly one state, from
 * the same status the admin lists show as badges, so the Content tab's filter,
 * the Languages tab's counts, and the badges always agree. Visitors are served
 * nothing in a language whose translation is soft-deleted or only proposed, so
 * both count as missing. A stale translation is stale whether or not it is
 * published, because it needs another pass either way.
 *
 * @param status - The item's status in the language, or undefined when it has
 *   neither a translation nor a proposal in it.
 * @returns The translation's state.
 */
function classifyTranslation(status: IContentTranslationStatus | undefined): TranslationState {
    let state: TranslationState = 'missing';
    if (status?.saved && !status.deleted) {
        if (status.stale) {
            state = 'stale';
        } else {
            state = status.published ? 'published' : 'draft';
        }
    }

    return state;
}

/**
 * Decide whether an item belongs in a status-filtered Content tab listing.
 * A proposal sits beside a translation in any state, so the `proposal` filter
 * is judged on its own rather than as a fifth state.
 *
 * @param statuses - Every status the item has, one per language.
 * @param language - The language the filter is judged against.
 * @param filter - The status the operator asked for.
 * @returns True when the item's translation into the language matches.
 */
function matchesTranslationFilter(
    statuses: ReadonlyArray<IContentTranslationStatus> | undefined,
    language: string,
    filter: Exclude<ContentTranslationFilter, 'all'>
): boolean {
    const status = statuses?.find((candidate) => candidate.language === language);

    return filter === 'proposal' ? status?.proposalPending === true : classifyTranslation(status) === filter;
}

/**
 * Check a caller's status filter, since the route passes the query string on
 * unchecked and an unknown value would otherwise match nothing in silence.
 *
 * @param status - The caller's filter; absent means every item.
 * @returns The filter to apply.
 * @throws Error when the value is not one the Content tab offers.
 */
function parseStatusFilter(status: unknown): ContentTranslationFilter {
    const filter = status === undefined ? 'all' : status;
    if (!CONTENT_TRANSLATION_FILTERS.includes(filter as ContentTranslationFilter)) {
        throw new ContentTranslationInputError(`"${String(status)}" is not a translation status; use one of ${CONTENT_TRANSLATION_FILTERS.join(', ')}`);
    }

    return filter as ContentTranslationFilter;
}

/**
 * Read a page size or offset, keeping it inside its range. A value that is
 * not a number is refused rather than replaced by the default, so a mistyped
 * query is reported instead of quietly showing a different page.
 *
 * @param value - The caller's value; absent takes the fallback.
 * @param name - The field's name, for the refusal message.
 * @param fallback - The value used when the caller gives none.
 * @param min - The smallest value accepted.
 * @param max - The largest value accepted; anything above is lowered to it.
 * @returns A whole number between `min` and `max`.
 * @throws Error when the value is not a finite number. `Number.isFinite`
 *   does not convert its argument, so a string from an untyped caller is
 *   refused too.
 */
function readPageNumber(value: number | undefined, name: string, fallback: number, min: number, max: number): number {
    if (value !== undefined && !Number.isFinite(value)) {
        throw new ContentTranslationInputError(`${name} must be a number`);
    }

    return value === undefined ? fallback : Math.min(max, Math.max(min, Math.floor(value)));
}

/**
 * Read one translated value as display text, joining a list with commas, so
 * the curation preview can show any field kind as a line of text.
 */
function fieldText(values: TranslationValues, name: string): string {
    const value = values[name];

    return Array.isArray(value) ? value.join(', ') : (value ?? '');
}

/**
 * Decide whether a translation needs another pass. A custom translation is
 * written for its own readers and never tracks the English, so it is never
 * stale however the English changes; any other translation is stale once the
 * English differs from the text it was saved against.
 *
 * @param state - The translation's state, holding its saved fingerprint and custom flag.
 * @param englishHash - Fingerprint of the English as it is now; undefined when
 *   the item could not be read, which counts as changed.
 * @returns True when a translator should look at the translation again.
 */
function isStale(state: Pick<IContentTranslationStateDocument, 'sourceHash' | 'custom'>, englishHash: string | undefined): boolean {
    return state.custom !== true && state.sourceHash !== englishHash;
}

/**
 * Work out the custom setting a translation will have once a proposal is
 * approved: the setting the proposal asks for, or the translation's current
 * one when the proposal asks for none. Approval and the queue item both use
 * this, so the curator is told exactly what approving will do.
 *
 * @param proposal - The proposal's review state.
 * @param state - The translation's current state, or null when none is saved.
 * @returns True when the approved translation will be custom.
 */
function customAfterApproval(
    proposal: Pick<IContentTranslationProposalDocument, 'custom'>,
    state: Pick<IContentTranslationStateDocument, 'custom'> | null
): boolean {
    return proposal.custom ?? (state?.custom === true);
}

/** A registered managed type together with its translation side. */
interface ITranslatableEntry {
    type: IManagedContentType<IContent, unknown, unknown>;
    translation: ITranslatableContentType<IContent>;
}

/**
 * A type's scanned rows together with the fact that the scan was capped,
 * so a listing and a language summary can both disclose a partial read
 * rather than presenting part of a type as all of it.
 */
interface IScannedItems {
    /** The live core rows that were read, most recently changed first. */
    rows: IContent[];

    /** True when the type holds more live items than one scan reads. */
    truncated: boolean;
}

/**
 * The state core keeps for one translation. The translated text is not here;
 * the content type stores it.
 */
export interface IContentTranslationStateDocument {
    /** Core content id of the translated item. */
    contentId: string;
    /** The managed content type of the item. */
    typeId: string;
    /** Language code of the translation. */
    language: string;
    /** Whether visitors are served the translation. */
    published: boolean;
    /** Fingerprint of the English text the translation was last saved against. */
    sourceHash: string;
    /**
     * Whether a curator marked the translation custom, so it no longer tracks
     * the English and is never stale. Absent on rows saved before the flag
     * existed, which reads as false.
     */
    custom?: boolean;
    /** When the translation was first saved. */
    createdAt: Date;
    /** Who first saved it. */
    createdBy: string;
    /** When it was last changed. */
    updatedAt: Date;
    /** Who last changed it. */
    updatedBy: string;
    /** Soft-delete marker; absent while the translation is live. */
    deletedAt?: Date;
    /** Who deleted it; absent while it is live. */
    deletedBy?: string;
}

/**
 * The review state core keeps for one proposed translation. The proposed text
 * is not here; the content type holds it beside the served text.
 */
export interface IContentTranslationProposalDocument {
    /** Core content id of the translated item. */
    contentId: string;
    /** The managed content type of the item. */
    typeId: string;
    /** Language code of the proposal. */
    language: string;
    /**
     * The current hold. Copied into the queue item's ref, so only the queue
     * item opened for this proposal can decide it.
     */
    holdId: string;
    /** The open curation queue item, once the hold recorded one. */
    curationItemId?: string;
    /** Fingerprint of the English text the proposal translates. */
    sourceHash: string;
    /** Who proposed it. */
    proposedBy: string;
    /** What produced it, such as an AI tool name. */
    source?: string;
    /**
     * The custom setting approval applies: true marks the translation custom,
     * false returns it to tracking the English, absent keeps it as it is.
     */
    custom?: boolean;
    /** When it was proposed. */
    proposedAt: Date;
}

/** Collaborators the translation service needs, wired by the content service. */
export interface IContentTranslationServiceDependencies {
    /** Core database holding `content_translations`. */
    database: IDatabaseService;
    /** Runs the `content.before*` veto hooks. */
    hookRegistry: IHookRegistry;
    /**
     * Reads items at the version an admin or a visitor sees, and lists and
     * counts a type's live items for the localization page's Content tab.
     */
    reader: Pick<IContentService, 'readAdmin' | 'readPublic' | 'list' | 'count'>;
    /** Looks up a registered managed type by id. */
    getType: (typeId: string) => IManagedContentType<IContent, unknown, unknown> | undefined;
    /** Lists every registered managed type. */
    listTypes: () => ReadonlyArray<IManagedContentType<IContent, unknown, unknown>>;
    /** Runs the AI Suggest request. */
    suggestions: Pick<ContentTranslationSuggestionService, 'suggest'>;
    /** Reads and writes the AI settings. */
    settings: Pick<ContentTranslationSettingsService, 'getSettings' | 'updateSettings'>;
    /**
     * Resolves the curation queue proposals are held in, per call, because
     * curation starts after this service is built.
     */
    getCuration: () => ICurationService | undefined;
    /**
     * Whether visitors can reach a language. Proposals are refused for a
     * language that is not enabled, so approved drafts do not pile up unseen
     * and all go live the day it is switched on.
     */
    isLanguageEnabled: (code: string) => Promise<boolean>;
    /**
     * Called after a change that can alter which addresses are served in which
     * language, so the localization snapshot is rebuilt.
     */
    onRoutesChanged: () => void;
    /** Scoped logger. */
    logger: ISystemLogService;
}

/**
 * Implements `IContentTranslationService` for every translatable managed type.
 */
export class ContentTranslationService implements IContentTranslationService {
    /**
     * @param deps - Collaborators wired by the content service.
     */
    constructor(private readonly deps: IContentTranslationServiceDependencies) {}

    /**
     * Create the indexes the state collection relies on. Called once at
     * bootstrap with the content service's own indexes.
     *
     * @returns Resolves when every index exists.
     */
    async ensureIndexes(): Promise<void> {
        await this.deps.database.createIndex(CONTENT_TRANSLATIONS_COLLECTION, { contentId: 1, language: 1 }, { unique: true });
        await this.deps.database.createIndex(CONTENT_TRANSLATIONS_COLLECTION, { typeId: 1, published: 1, deletedAt: 1 });
        await this.deps.database.createIndex(CONTENT_TRANSLATIONS_COLLECTION, { typeId: 1, language: 1, published: 1 });
        await this.deps.database.createIndex(CONTENT_TRANSLATION_PROPOSALS_COLLECTION, { contentId: 1, language: 1 }, { unique: true });

        return;
    }

    // ------------------------------------------------------------------ admin

    /**
     * Load an item's English source and every translation of it.
     *
     * @param typeId - The managed content type.
     * @param id - Core content id of the item.
     * @returns The source and the translations, ordered by language code.
     */
    async getOverview(typeId: string, id: string): Promise<IContentTranslationOverview> {
        const entry = this.requireTranslatable(typeId);
        const [latest] = await this.deps.reader.readAdmin(typeId, [id]);
        if (!latest) {
            throw new ContentError('not-found', `No ${entry.type.label} with id ${id}`);
        }
        const [served] = await this.deps.reader.readPublic(typeId, [id]);
        const english = entry.translation.extractTranslatable(served ?? latest);
        const englishHash = this.hashValues(entry.translation.translatableFields, english);
        const latestHash = this.hashValues(entry.translation.translatableFields, entry.translation.extractTranslatable(latest));

        const states = await this.collection().find({ contentId: id }).sort({ language: 1 }).toArray();
        const records = states.length > 0
            ? await entry.translation.readTranslations(states.map((state) => ({ id, language: state.language })))
            : [];

        return {
            source: {
                typeId,
                contentId: id,
                fields: [...entry.translation.translatableFields],
                values: english,
                pendingEdit: latest.curation === 'pending' && latestHash !== englishHash
            },
            translations: states.map((state) => this.toTranslation(state, records, englishHash)),
            proposals: await this.listProposals(entry, id, englishHash, states)
        };
    }

    /**
     * Summarize the translations of a batch of items for an admin list. The
     * state rows come from core's own collection in one query; the English
     * text is read only for items with a translation that tracks it, so the
     * stale flag can be worked out, and the translated text is never read.
     *
     * @param typeId - The managed content type.
     * @param ids - Core content ids of the listed items; at most
     *   `MAX_TRANSLATION_STATUS_IDS` are summarized.
     * @returns Each translated item's statuses, keyed by content id, ordered by language.
     */
    async summarizeTranslations(
        typeId: string,
        ids: ReadonlyArray<string>
    ): Promise<Record<string, IContentTranslationStatus[]>> {
        const entry = this.requireTranslatable(typeId);
        const wanted = Array.from(new Set(ids.map((id) => String(id)))).slice(0, MAX_TRANSLATION_STATUS_IDS);

        return Object.fromEntries(await this.collectStatuses(entry, wanted));
    }

    /**
     * List every registered translatable type with its live item count, for
     * the localization page's type picker. The registry is read on every
     * call, so a plugin's type appears once the plugin registers it and drops
     * out when the plugin is disabled, with nothing to configure here.
     *
     * @returns Each translatable type, ordered by label.
     */
    async listTranslatableTypes(): Promise<ITranslatableContentTypeSummary[]> {
        const summaries: ITranslatableContentTypeSummary[] = [];
        for (const entry of this.listTranslatableEntries()) {
            summaries.push({
                typeId: entry.type.typeId,
                label: entry.type.label,
                itemCount: await this.deps.reader.count({ typeId: entry.type.typeId })
            });
        }

        return summaries.sort((a, b) => a.label.localeCompare(b.label) || a.typeId.localeCompare(b.typeId));
    }

    /**
     * List one page of a type's live items for the localization page's
     * Content tab, most recently changed first. With a status filter, every
     * item of the type is placed in a state for the language first, so the
     * page and the total cover the whole type rather than one page of it.
     * Without one, only the page's own items have their statuses read. The
     * title comes from the type's `describe`, and the public path from its
     * `listPublicPaths` at the served version, or the latest edit when no
     * version is served yet.
     *
     * @param query - The type, the optional language and status filter, and the page.
     * @returns The page of items, the total the filter matched, and whether
     *   the scan cap left older items out.
     * @throws ContentError `unknown-type` when the type is not registered or
     *   not translatable.
     * @throws Error when the status is unknown, a status other than `all`
     *   comes without a language, the language is malformed or the default
     *   language, or `limit` or `offset` is not a number.
     */
    async listTranslationItems(query: IContentTranslationItemQuery): Promise<IContentTranslationItemPage> {
        const entry = this.requireTranslatable(query.typeId);
        const status = parseStatusFilter(query.status);
        const language = status === 'all' ? undefined : this.requireFilterLanguage(query.language, status);
        const limit = readPageNumber(query.limit, 'limit', DEFAULT_CONTENT_TRANSLATION_PAGE_SIZE, 1, MAX_CONTENT_TRANSLATION_PAGE_SIZE);
        const offset = readPageNumber(query.offset, 'offset', 0, 0, Number.MAX_SAFE_INTEGER);
        const { rows, truncated } = await this.scanLiveItems(entry);

        let matching = rows;
        let statuses = new Map<string, IContentTranslationStatus[]>();
        if (language !== undefined && status !== 'all') {
            statuses = await this.collectStatuses(entry, rows.map((row) => row.id));
            matching = rows.filter((row) => matchesTranslationFilter(statuses.get(row.id), language, status));
        }
        const page = matching.slice(offset, offset + limit);
        if (language === undefined) {
            statuses = await this.collectStatuses(entry, page.map((row) => row.id));
        }
        const english = await this.loadEnglishItems(entry, page.map((row) => row.id));

        return {
            typeId: entry.type.typeId,
            items: await Promise.all(page.map((row) => this.describeItem(entry, row, english.get(row.id), statuses.get(row.id) ?? []))),
            total: matching.length,
            limit,
            offset,
            truncated
        };
    }

    /**
     * Count, for each language, how many live items of every translatable
     * type are published, stale, drafts, missing, and waiting on a proposal.
     * Each item is placed by the same rule the Content tab filters by, so a
     * count here matches the length of the filtered list it leads to.
     *
     * @param languages - The language codes to count; repeats are counted once.
     * @returns One entry per distinct language, in the order first given.
     * @throws Error when a code is malformed or the default language.
     */
    async summarizeLanguages(languages: ReadonlyArray<string>): Promise<IContentTranslationProgress[]> {
        const progress: IContentTranslationProgress[] = [];
        for (const language of languages) {
            this.requireLanguage(language);
            if (!progress.some((entry) => entry.language === language)) {
                progress.push({ language, items: 0, published: 0, stale: 0, drafts: 0, missing: 0, proposals: 0, truncated: false });
            }
        }
        const entries = progress.length > 0 ? this.listTranslatableEntries() : [];
        for (const entry of entries) {
            const { rows, truncated } = await this.scanLiveItems(entry);
            const statuses = await this.collectStatuses(entry, rows.map((row) => row.id));
            for (const row of rows) {
                for (const counts of progress) {
                    const status = statuses.get(row.id)?.find((candidate) => candidate.language === counts.language);
                    counts.items += 1;
                    counts[PROGRESS_FIELD[classifyTranslation(status)]] += 1;
                    counts.proposals += status?.proposalPending ? 1 : 0;
                }
            }
            if (truncated) {
                for (const counts of progress) {
                    counts.truncated = true;
                }
            }
        }

        return progress;
    }

    /**
     * Create or replace a translation. The values are checked against the
     * type's field list before the veto hooks run, so a hook sees exactly what
     * will be stored. A proposal waiting for review in the same language is
     * closed, because the curator's save replaces what it proposed. The
     * custom flag follows `input.custom` when given and is otherwise kept.
     *
     * @param typeId - The managed content type.
     * @param id - Core content id of the item.
     * @param language - Language code of the translation.
     * @param input - The translated values, the published switch, and
     *   optionally the custom flag.
     * @param actor - Who is saving; must be a curator.
     * @returns The saved translation.
     */
    async saveTranslation(
        typeId: string,
        id: string,
        language: string,
        input: IContentTranslationWrite,
        actor: IContentActor
    ): Promise<IContentTranslation> {
        const entry = this.requireTranslatable(typeId);
        this.requireCurator(actor, entry);
        this.requireLanguage(language);
        await this.requireLiveItem(entry, id);
        const existing = await this.findState(id, language);
        if (existing?.deletedAt) {
            throw new ContentError('deleted', `The "${language}" translation is deleted; restore it before changing it`);
        }
        const values = this.validateValues(entry.translation.translatableFields, input?.values);
        const custom = typeof input?.custom === 'boolean' ? input.custom : existing?.custom === true;
        const write: IContentTranslationWrite = { values, published: input?.published === true, custom };
        await this.runVeto(HOOKS.content.beforeUpdate, { operation: 'update', typeId, id, actor, input: write, language });

        const englishHash = await this.englishHash(entry, id);
        await entry.translation.writeTranslation(id, language, values);
        const now = new Date();
        await this.collection().updateOne(
            { contentId: id, language },
            {
                $set: { typeId, published: write.published, custom, sourceHash: englishHash, updatedAt: now, updatedBy: actor.id },
                $setOnInsert: { createdAt: now, createdBy: actor.id }
            },
            { upsert: true }
        );
        await this.supersedeProposal(entry, id, language, actor);
        await this.notifyChanged(entry, id, language);
        this.deps.logger.info({ typeId, id, language, actor: actor.id, published: write.published, custom }, 'Content translation saved');

        return this.readOne(entry, id, language, englishHash);
    }

    /**
     * Soft-delete a translation. The stored values stay for a restore. A
     * proposal waiting for review in the same language is closed, so it
     * cannot bring the deleted translation back when approved.
     *
     * @param typeId - The managed content type.
     * @param id - Core content id of the item.
     * @param language - Language code of the translation.
     * @param actor - Who is deleting it; must be a curator.
     */
    async deleteTranslation(typeId: string, id: string, language: string, actor: IContentActor): Promise<void> {
        const entry = this.requireTranslatable(typeId);
        this.requireCurator(actor, entry);
        const state = await this.requireState(id, language);
        if (state.deletedAt) {
            throw new ContentError('deleted', `The "${language}" translation is already deleted`);
        }
        await this.runVeto(HOOKS.content.beforeDelete, { operation: 'delete', typeId, id, actor, language });

        const now = new Date();
        await this.collection().updateOne(
            { contentId: id, language },
            { $set: { deletedAt: now, deletedBy: actor.id, updatedAt: now, updatedBy: actor.id } }
        );
        await this.supersedeProposal(entry, id, language, actor);
        await this.notifyChanged(entry, id, language);
        this.deps.logger.info({ typeId, id, language, actor: actor.id }, 'Content translation soft-deleted');

        return;
    }

    /**
     * Bring back a soft-deleted translation.
     *
     * @param typeId - The managed content type.
     * @param id - Core content id of the item.
     * @param language - Language code of the translation.
     * @param actor - Who is restoring it; must be a curator.
     * @returns The restored translation.
     */
    async restoreTranslation(typeId: string, id: string, language: string, actor: IContentActor): Promise<IContentTranslation> {
        const entry = this.requireTranslatable(typeId);
        this.requireCurator(actor, entry);
        const state = await this.requireState(id, language);
        if (!state.deletedAt) {
            throw new ContentError('not-deleted', `The "${language}" translation is not deleted`);
        }
        await this.runVeto(HOOKS.content.beforeRestore, { operation: 'restore', typeId, id, actor, language });

        await this.collection().updateOne(
            { contentId: id, language },
            { $set: { updatedAt: new Date(), updatedBy: actor.id }, $unset: { deletedAt: '', deletedBy: '' } }
        );
        await this.notifyChanged(entry, id, language);
        this.deps.logger.info({ typeId, id, language, actor: actor.id }, 'Content translation restored');

        return this.readOne(entry, id, language, await this.englishHash(entry, id));
    }

    /**
     * Ask an AI model to translate an item. The existing translation is sent
     * along as the one to update only when it is stale, so the model updates
     * it instead of starting over. A custom translation is never stale.
     *
     * @param typeId - The managed content type.
     * @param id - Core content id of the item.
     * @param language - Target language code.
     * @param actor - Who asked, for the log.
     * @returns The suggested values, the model's notes, and the cost.
     * @throws ContentTranslationProviderError when the suggestion adds a TRON
     *   address or a link to another site that the English does not contain.
     *   "Translate all" publishes a suggestion with nobody reading it, so the
     *   model's text faces the same refusals as a proposed translation.
     */
    async suggestTranslation(
        typeId: string,
        id: string,
        language: string,
        actor: IContentActor
    ): Promise<IContentTranslationSuggestion> {
        const entry = this.requireTranslatable(typeId);
        await this.requireLiveItem(entry, id);
        const fields = entry.translation.translatableFields;
        const english = entry.translation.extractTranslatable(await this.loadEnglish(entry, id));
        const state = await this.findState(id, language);
        const live = state && !state.deletedAt ? state : null;
        const [record] = live ? await entry.translation.readTranslations([{ id, language }]) : [];
        const existing = record?.values ?? null;
        const stale = live !== null && isStale(live, this.hashValues(fields, english));
        const suggestion = await this.deps.suggestions.suggest(
            { typeId, id, language },
            { fields, english, previous: stale ? existing : null, existing },
            actor.id
        );
        // An added TRON address or link to another site is the tampering a
        // reader who does not know the language would miss, and "Translate
        // all" publishes each suggestion with no reader at all.
        const anchors = findTranslationMismatches(fields, english, suggestion.values, language);
        if (anchors.refusals.length > 0) {
            throw new ContentTranslationProviderError(`${anchors.refusals.join(' ')} Translate this language by hand instead.`);
        }

        return suggestion;
    }

    // -------------------------------------------------------------- proposals

    /**
     * Hold a proposed translation for curator review. The checks run in the
     * order that refuses a bad proposal before anything is stored: the type
     * must accept proposals, the language must be enabled, the item must be
     * served, the English must not have changed, and the values must pass the
     * field list, the type's own rules, and the anchor comparison, which
     * refuses a TRON address or external link the English lacks. Only then
     * are the values held and a queue item opened. A proposal already open
     * for the language is replaced, and its queue item is closed as
     * superseded. The other differences the comparison finds are allowed and
     * returned, and the queue item lists them for the curator.
     *
     * @param typeId - The managed content type.
     * @param id - Core content id of the item.
     * @param language - Language code of the translation.
     * @param input - The proposed values, the English fingerprint they
     *   follow, and an optional custom setting to apply on approval.
     * @param actor - Who is proposing; recorded on the proposal.
     * @returns Whether the proposal waits for review, its queue item, and how
     *   it differs from the English.
     */
    async proposeTranslation(
        typeId: string,
        id: string,
        language: string,
        input: IContentTranslationProposalInput,
        actor: IContentActor
    ): Promise<IContentTranslationProposalOutcome> {
        const entry = this.requireTranslatable(typeId);
        const proposals = this.requireProposals(entry);
        this.requireLanguage(language);
        await this.requireEnabledLanguage(language);
        const [served] = await this.deps.reader.readPublic(typeId, [id]);
        if (!served) {
            throw new ContentError('not-found', `No ${entry.type.label} with id ${id} is served to visitors, so it cannot be translated by proposal`);
        }
        const fields = entry.translation.translatableFields;
        const english = entry.translation.extractTranslatable(served);
        const englishHash = this.hashValues(fields, english);
        if (input?.sourceHash !== englishHash) {
            throw new ContentError('source-changed', `The English text of this ${entry.type.label} has changed since it was read; read it again and translate the current text`);
        }
        const state = await this.findState(id, language);
        if (state?.deletedAt) {
            throw new ContentError('deleted', `The "${language}" translation is deleted; a curator must restore it before it can change`);
        }
        const [saved] = state ? await entry.translation.readTranslations([{ id, language }]) : [];
        const values = this.buildProposalValues(fields, input?.values, saved?.values);
        try {
            await proposals.validate(values);
        } catch (error) {
            // The contract asks a type to refuse values with a descriptive
            // Error, so its message is what the proposer needs to fix them.
            throw new ContentTranslationInputError(error instanceof Error ? error.message : String(error));
        }
        const anchors = findTranslationMismatches(fields, english, values, language);
        if (anchors.refusals.length > 0) {
            throw new ContentTranslationInputError(anchors.refusals.join(' '));
        }
        const custom = typeof input?.custom === 'boolean' ? input.custom : undefined;
        await this.runVeto(HOOKS.content.beforeUpdate, {
            operation: 'update',
            typeId,
            id,
            actor,
            input: { values, published: state?.published === true, custom: custom ?? (state?.custom === true) },
            language
        });
        const curation = this.requireCuration();

        const previous = await this.findProposal(id, language);
        const holdId = randomUUID();
        const source = typeof input.source === 'string' && input.source.trim() !== '' ? input.source.trim() : undefined;
        // Record the new hold before writing the new text. An approval of the
        // older hold re-reads the hold after reading the text, so once the
        // hold has moved it refuses rather than publishing text it never showed.
        // Fields a newer proposal leaves out are unset, so nothing an older
        // proposal asked for, such as its custom request, survives into it.
        await this.proposalCollection().updateOne(
            { contentId: id, language },
            {
                $set: {
                    typeId,
                    holdId,
                    sourceHash: englishHash,
                    proposedBy: actor.id,
                    proposedAt: new Date(),
                    ...(source ? { source } : {}),
                    ...(custom !== undefined ? { custom } : {})
                },
                $unset: {
                    curationItemId: '',
                    ...(source ? {} : { source: '' }),
                    ...(custom !== undefined ? {} : { custom: '' })
                }
            },
            { upsert: true }
        );
        if (previous?.curationItemId) {
            await this.closeQueueItem(curation, previous.curationItemId, SUPERSEDED_DECIDER);
        }

        let item: ICurationItem;
        try {
            await proposals.write(id, language, values);
            item = await curation.hold({
                typeId: CONTENT_TRANSLATION_CURATION_TYPE_ID,
                ref: { typeId, id, language, holdId },
                source: source ?? actor.id
            });
        } catch (error) {
            await this.discardProposal(entry, id, language, holdId);
            throw error;
        }
        // A policy bypass may approve the item inside hold(), which has then
        // already applied the decision and removed the proposal, so the
        // filter below matches nothing and the outcome reports it as decided.
        const recorded = item.status === 'pending'
            ? (await this.proposalCollection().updateOne({ contentId: id, language, holdId }, { $set: { curationItemId: item.id } })).matchedCount > 0
            : false;
        this.deps.logger.info(
            { typeId, id, language, actor: actor.id, curationItemId: item.id, status: item.status, custom, differences: anchors.differences.length },
            'Content translation proposed'
        );

        return {
            typeId,
            contentId: id,
            language,
            pendingReview: recorded,
            ...(recorded ? { curationItemId: item.id } : {}),
            differences: anchors.differences
        };
    }

    /**
     * Read the served English and served translation a proposer works from.
     *
     * @param typeId - The managed content type.
     * @param id - Core content id of the item.
     * @param language - Language code of the translation.
     * @returns The context, or null when the item is not served to visitors.
     */
    async getTranslationContext(typeId: string, id: string, language: string): Promise<IContentTranslationContext | null> {
        const entry = this.requireTranslatable(typeId);
        this.requireLanguage(language);
        const [served] = await this.deps.reader.readPublic(typeId, [id]);
        let context: IContentTranslationContext | null = null;
        if (served) {
            const fields = entry.translation.translatableFields;
            const source = entry.translation.extractTranslatable(served);
            const sourceHash = this.hashValues(fields, source);
            const state = await this.findState(id, language);
            const live = state && state.published && !state.deletedAt ? state : null;
            const [record] = live ? await entry.translation.readTranslations([{ id, language }]) : [];
            context = {
                typeId,
                contentId: id,
                language,
                fields: [...fields],
                source,
                sourceHash,
                translation: live && record
                    ? { values: record.values, stale: isStale(live, sourceHash), custom: live.custom === true, updatedAt: live.updatedAt }
                    : null,
                proposalPending: (await this.findProposal(id, language)) !== null
            };
        }

        return context;
    }

    /**
     * Record a curator's decision on a proposed translation. Called by the
     * `core:content-translation` curation binding when the queue commits a
     * decision.
     *
     * A decision is applied only when the queue item's `holdId` matches the
     * proposal's, so a queue item left open for an older proposal can never
     * approve the newer text in its place. Approving a stale one throws
     * `superseded`; rejecting one changes nothing.
     *
     * An approval is refused when the item or the translation was deleted
     * since, or the English changed since the proposal was made. The queue
     * has already recorded the decision by then, so the proposal is dropped
     * in every refused case rather than left with no queue item to decide it.
     *
     * @param ref - The queue item's ref, `{ typeId, id, language, holdId }`.
     * @param decision - The curator's decision.
     * @throws ContentError `superseded`, `deleted`, or `source-changed` when an
     *   approval cannot be applied.
     */
    async applyProposalDecision(ref: Record<string, unknown>, decision: Exclude<ContentCurationState, 'pending'>): Promise<void> {
        const { typeId, id, language, holdId } = this.parseProposalRef(ref);
        const entry = this.requireTranslatable(typeId);
        const proposal = await this.findProposal(id, language);
        if (!proposal || proposal.holdId !== holdId) {
            this.deps.logger.warn({ typeId, id, language, decision, holdId }, 'Translation proposal decision on a superseded hold ignored');
            if (decision === 'approved') {
                throw new ContentError('superseded', `This review item no longer holds the current proposed "${language}" translation; nothing was changed`);
            }
        } else if (decision === 'approved') {
            try {
                await this.approveProposal(entry, proposal);
            } catch (error) {
                await this.discardProposal(entry, id, language, holdId);
                throw error;
            }
            this.deps.logger.info({ typeId, id, language }, 'Translation proposal approved');
        } else {
            await this.discardProposal(entry, id, language, holdId);
            this.deps.logger.info({ typeId, id, language }, 'Translation proposal rejected');
        }

        return;
    }

    /**
     * Render a proposed translation for the curation queue. The body is the
     * proposed text of the type's Markdown field, and the details name the
     * language, the English title, who proposed it, whether the English has
     * changed since, any change to the custom setting approval would make,
     * and every difference in numbers, links, and TRON addresses from the
     * English, so a curator can judge it without opening the editor or
     * reading the language.
     *
     * A ref is described only while its hold is still the open proposal. A
     * replaced proposal keeps neither its text nor its proposer, so describing
     * a superseded ref would attribute the replacement's words and proposer to
     * the older submission. Refusing it makes curation keep the preview it
     * cached when that older proposal was held, which is the faithful record.
     *
     * @param ref - The queue item's ref, `{ typeId, id, language, holdId }`.
     * @returns A read-only descriptor.
     * @throws ContentError `superseded` when the ref names a hold that is no
     *   longer the open proposal for that language.
     */
    async describeProposal(ref: Record<string, unknown>): Promise<IContentDescriptor> {
        const { typeId, id, language, holdId } = this.parseProposalRef(ref);
        const entry = this.requireTranslatable(typeId);
        const proposal = await this.requireOpenHold(id, language, holdId);
        const fields = entry.translation.translatableFields;
        const [proposed] = entry.translation.proposals ? await entry.translation.proposals.read([{ id, language }]) : [];
        const [served] = await this.deps.reader.readPublic(typeId, [id]);
        const english = served ? entry.translation.extractTranslatable(served) : {};
        const values = proposed?.values ?? {};
        const markdownField = fields.find((field) => field.kind === 'markdown') ?? fields.find((field) => field.kind === 'multiline');
        const englishTitle = fieldText(english, 'title');
        const state = await this.findState(id, language);
        const customNow = state?.custom === true;
        const customAfter = customAfterApproval(proposal, state);
        const details = [
            { label: 'Language', value: language },
            { label: 'Content type', value: entry.type.label },
            { label: 'English title', value: englishTitle || id },
            { label: 'Proposed by', value: proposal.proposedBy },
            ...(proposal.source ? [{ label: 'Source', value: proposal.source }] : []),
            ...(customAfter && !customNow
                ? [{ label: 'Custom version', value: 'Approving marks this version as custom. It stops tracking the English and is never flagged stale.' }]
                : []),
            ...(!customAfter && customNow
                ? [{ label: 'Custom version', value: 'Approving returns this custom version to tracking the English, so it is flagged stale when the English changes.' }]
                : []),
            ...(served && !customAfter && proposal.sourceHash !== this.hashValues(fields, english)
                ? [{ label: 'Warning', value: 'The English changed after this was proposed; approving it will be refused.' }]
                : []),
            // Recomputed on every read against the English visitors read now,
            // so the list matches what approving would put live.
            ...(served
                ? findTranslationMismatches(fields, english, values, language).differences
                    .map((difference) => ({ label: 'Differs from the English', value: difference }))
                : [])
        ];
        for (const field of fields) {
            if (field.kind !== 'url' && field.name !== markdownField?.name && fieldText(values, field.name) !== '') {
                details.push({ label: field.label, value: fieldText(values, field.name) });
            }
        }

        return {
            title: `${entry.type.label} translation (${language}): ${fieldText(values, 'title') || englishTitle || id}`,
            summary: `A proposed ${language} translation of "${englishTitle || id}". Approving it ${state?.published ? 'replaces the translation visitors read' : 'saves it as a draft that a curator publishes from the translation editor'}.`,
            ...(markdownField ? { body: fieldText(values, markdownField.name) } : {}),
            details,
            editable: false
        };
    }

    /**
     * Compare a proposed translation with the translation visitors are served
     * in that language, over every field a translator writes. A language with
     * no served translation has nothing to compare against and gets the
     * `none` baseline, and the curator reads the proposal in full instead.
     *
     * @param ref - The queue item's ref, `{ typeId, id, language, holdId }`.
     * @returns The change set.
     * @throws ContentError `superseded` when the ref names a hold that is no
     *   longer the open proposal, so the queue records no comparison rather
     *   than one against a newer proposal's text.
     */
    async describeProposalChanges(ref: Record<string, unknown>): Promise<IContentChangeSet> {
        const { typeId, id, language, holdId } = this.parseProposalRef(ref);
        const entry = this.requireTranslatable(typeId);
        await this.requireOpenHold(id, language, holdId);
        const fields = entry.translation.translatableFields
            .filter((field) => field.kind !== 'url')
            .map((field) => ({ name: field.name, label: field.label }));
        const [proposed] = entry.translation.proposals ? await entry.translation.proposals.read([{ id, language }]) : [];
        const state = await this.findState(id, language);
        const [saved] = state?.published && !state.deletedAt ? await entry.translation.readTranslations([{ id, language }]) : [];

        return proposed && saved
            ? buildContentChangeSet(fields, saved.values, proposed.values)
            : { baseline: 'none', changes: [], unchangedFields: [] };
    }

    // ----------------------------------------------------------------- public

    /**
     * Read the translation a visitor is served, or null when the item is not
     * visible or the translation is not live and published.
     *
     * @param typeId - The managed content type.
     * @param id - Core content id of the item.
     * @param language - Language code requested.
     * @returns The served item and translated values, or null.
     */
    async readPublicTranslation<T extends IContent>(
        typeId: string,
        id: string,
        language: string
    ): Promise<IServedContentTranslation<T> | null> {
        const entry = this.requireTranslatable(typeId);
        let served: IServedContentTranslation<T> | null = null;
        const state = LANGUAGE_CODE_PATTERN.test(language) && language !== DEFAULT_LANGUAGE
            ? await this.collection().findOne({ contentId: id, language, published: true, deletedAt: { $exists: false } })
            : null;
        if (state) {
            const [item] = await this.deps.reader.readPublic<T>(typeId, [id]);
            const [record] = item ? await entry.translation.readTranslations([{ id, language }]) : [];
            if (item && record) {
                served = { item, language, values: record.values, createdAt: state.createdAt, updatedAt: state.updatedAt };
            }
        }

        return served;
    }

    /**
     * List the items of one type with a published, live translation into a
     * language, for a translated index page.
     *
     * @param typeId - The managed content type.
     * @param language - Language code.
     * @returns Core content ids, in no particular order.
     */
    async listPublishedTranslationIds(typeId: string, language: string): Promise<string[]> {
        this.requireTranslatable(typeId);
        let ids: string[] = [];
        if (LANGUAGE_CODE_PATTERN.test(language) && language !== DEFAULT_LANGUAGE) {
            const states = await this.collection()
                .find(
                    { typeId, language, published: true, deletedAt: { $exists: false } },
                    { projection: { contentId: 1 } }
                )
                .toArray();
            ids = states.map((state) => state.contentId);
        }

        return ids;
    }

    /**
     * List every address with a published, live translation, across all
     * translatable types.
     *
     * @returns One route per address, sorted by path.
     */
    async listLocalizedRoutes(): Promise<IPublicLocalizedRoute[]> {
        const routes = new Map<string, Set<string>>();
        for (const { type, translation } of this.listTranslatableEntries()) {
            const states = await this.collection()
                .find(
                    { typeId: type.typeId, published: true, deletedAt: { $exists: false } },
                    { projection: { contentId: 1, language: 1 } }
                )
                .toArray();
            const languagesById = new Map<string, Set<string>>();
            for (const state of states) {
                const languages = languagesById.get(state.contentId) ?? new Set<string>();
                languages.add(state.language);
                languagesById.set(state.contentId, languages);
            }
            const items = languagesById.size > 0
                ? await this.deps.reader.readPublic(type.typeId, [...languagesById.keys()])
                : [];
            for (const item of items) {
                const languages = languagesById.get(item.id) ?? new Set<string>();
                const paths = translation.listPublicPaths(item).filter(isExactPublicPath);
                for (const path of paths) {
                    const merged = routes.get(path) ?? new Set<string>();
                    languages.forEach((language) => merged.add(language));
                    routes.set(path, merged);
                }
            }
        }

        return [...routes.entries()]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([pattern, languages]) => ({ pattern, languages: [...languages].sort() }));
    }

    // --------------------------------------------------------------- settings

    /**
     * Read the AI settings for translation suggestions.
     *
     * @returns The settings.
     */
    async getSettings(): Promise<IContentTranslationSettings> {
        return this.deps.settings.getSettings();
    }

    /**
     * Change the AI settings for translation suggestions.
     *
     * @param updates - The fields to change.
     * @returns The settings after the change.
     */
    async updateSettings(
        updates: Partial<Omit<IContentTranslationSettings, 'updatedAt'>>
    ): Promise<IContentTranslationSettings> {
        return this.deps.settings.updateSettings(updates);
    }

    /**
     * Build the store a content type keeps its translated values in.
     *
     * @param database - The content type's own database.
     * @param collectionName - The collection to keep values in.
     * @returns The store.
     */
    createValueStore(database: IDatabaseService, collectionName: string): ITranslationValueStore {
        return new ContentTranslationStore(database, collectionName);
    }

    // -------------------------------------------------------------- internals

    /** The typed handle on the `content_translations` state collection. */
    private collection() {
        return this.deps.database.getCollection<IContentTranslationStateDocument>(CONTENT_TRANSLATIONS_COLLECTION);
    }

    /** The typed handle on the `content_translation_proposals` review-state collection. */
    private proposalCollection() {
        return this.deps.database.getCollection<IContentTranslationProposalDocument>(CONTENT_TRANSLATION_PROPOSALS_COLLECTION);
    }

    /**
     * Resolve a type's proposal storage.
     *
     * @param entry - The translatable type.
     * @returns The type's proposal storage.
     * @throws ContentError `forbidden` when the type accepts no proposals.
     */
    private requireProposals(entry: ITranslatableEntry): ITranslationProposals {
        const proposals = entry.translation.proposals;
        if (!proposals) {
            throw new ContentError('forbidden', `Translations of a ${entry.type.label} cannot be proposed; only a curator can change them`);
        }

        return proposals;
    }

    /**
     * Refuse a proposal into a language visitors cannot reach yet.
     *
     * @param language - The language code, already checked for format.
     * @throws Error when the language is unknown or not enabled.
     */
    private async requireEnabledLanguage(language: string): Promise<void> {
        if (!(await this.deps.isLanguageEnabled(language))) {
            throw new ContentTranslationInputError(`"${language}" is not an enabled language on this site; translations can be proposed only into enabled languages`);
        }

        return;
    }

    /**
     * Resolve the curation queue a proposal is held in.
     *
     * @returns The live curation service.
     * @throws ContentError `curation-unavailable` when it is not running, so a
     *   proposal is refused rather than stored with nothing to decide it.
     */
    private requireCuration(): ICurationService {
        const curation = this.deps.getCuration();
        if (!curation) {
            throw new ContentError('curation-unavailable', 'A proposed translation needs curator review, but the curation service is not available.');
        }

        return curation;
    }

    /**
     * Load the open proposal a queue item names, refusing a ref whose hold has
     * been replaced or dropped, so nothing reports a newer proposal's text
     * under an older queue item.
     *
     * @param id - Core content id of the item.
     * @param language - Language code of the proposal.
     * @param holdId - The hold the queue item was opened for.
     * @returns The open proposal.
     * @throws ContentError `superseded` when the hold is no longer the open one.
     */
    private async requireOpenHold(id: string, language: string, holdId: string): Promise<IContentTranslationProposalDocument> {
        const proposal = await this.findProposal(id, language);
        if (!proposal || proposal.holdId !== holdId) {
            throw new ContentError('superseded', `This review item no longer holds the current proposed "${language}" translation`);
        }

        return proposal;
    }

    /** Load a proposal's review state, or null when none is open for that language. */
    private async findProposal(id: string, language: string): Promise<IContentTranslationProposalDocument | null> {
        return this.proposalCollection().findOne({ contentId: id, language }, { projection: { _id: 0 } });
    }

    /**
     * Read the open proposals of one item for the translation editor.
     *
     * @param entry - The translatable type.
     * @param id - Core content id of the item.
     * @param englishHash - Fingerprint of the English as it is now, for the stale flag.
     * @param states - The item's translation states, so a proposal that would
     *   leave its translation custom is not reported as stale.
     * @returns The proposals, ordered by language code.
     */
    private async listProposals(
        entry: ITranslatableEntry,
        id: string,
        englishHash: string,
        states: ReadonlyArray<IContentTranslationStateDocument>
    ): Promise<IContentTranslationProposal[]> {
        const docs = await this.proposalCollection().find({ contentId: id }).sort({ language: 1 }).toArray();
        const records = docs.length > 0 && entry.translation.proposals
            ? await entry.translation.proposals.read(docs.map((doc) => ({ id, language: doc.language })))
            : [];

        return docs.map((doc) => ({
            language: doc.language,
            values: records.find((record) => record.language === doc.language)?.values ?? {},
            stale: !customAfterApproval(doc, states.find((state) => state.language === doc.language) ?? null)
                && doc.sourceHash !== englishHash,
            ...(doc.custom !== undefined ? { custom: doc.custom } : {}),
            proposedBy: doc.proposedBy,
            ...(doc.source ? { source: doc.source } : {}),
            proposedAt: doc.proposedAt,
            ...(doc.curationItemId ? { curationItemId: doc.curationItemId } : {})
        }));
    }

    /**
     * Build the values a proposal holds: the caller's text for every field a
     * translator writes, checked against the field list, and the saved
     * translation's value for every `url` field, because links to images are
     * not proposable.
     *
     * @param fields - The type's translatable fields.
     * @param raw - The caller's values.
     * @param saved - The saved translation's values, when there is one.
     * @returns One value per declared field.
     */
    private buildProposalValues(
        fields: ReadonlyArray<ITranslatableField>,
        raw: unknown,
        saved: TranslationValues | undefined
    ): TranslationValues {
        const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
        const text: Record<string, unknown> = {};
        for (const field of fields) {
            if (field.kind !== 'url') {
                text[field.name] = input[field.name];
            }
        }
        const values = this.validateValues(fields.filter((field) => field.kind !== 'url'), text);
        for (const field of fields) {
            if (field.kind === 'url') {
                const kept = saved?.[field.name];
                values[field.name] = typeof kept === 'string' ? kept : '';
            }
        }

        return values;
    }

    /**
     * Make an approved proposal the saved translation. The English must still
     * be the text it translated, unless the approved translation will be
     * custom, which does not track the English. Neither the item nor the
     * translation may have been deleted since. Approval keeps the
     * translation's published state, saves a language with no translation
     * yet as a draft, and applies the custom setting the proposal asked for.
     *
     * @param entry - The translatable type.
     * @param proposal - The proposal being approved.
     * @throws ContentError `deleted` or `source-changed` when it cannot be
     *   applied, or `superseded` when a newer proposal replaced it meanwhile.
     */
    private async approveProposal(entry: ITranslatableEntry, proposal: IContentTranslationProposalDocument): Promise<void> {
        const { contentId: id, language } = proposal;
        const proposals = this.requireProposals(entry);
        await this.requireLiveItem(entry, id);
        const state = await this.findState(id, language);
        if (state?.deletedAt) {
            throw new ContentError('deleted', `The "${language}" translation was deleted after this was proposed; nothing was changed`);
        }
        if (!customAfterApproval(proposal, state) && (await this.englishHash(entry, id)) !== proposal.sourceHash) {
            throw new ContentError('source-changed', `The English text changed after this "${language}" translation was proposed; nothing was changed`);
        }
        const [record] = await proposals.read([{ id, language }]);
        if (!record) {
            throw new Error(`The proposed "${language}" translation of ${id} has no stored text`);
        }
        // The held text is keyed by item and language alone, so a proposal
        // made while the checks above ran has already replaced it. Read the
        // hold again and refuse unless it is still this one, or the approval
        // publishes text the curator never reviewed. `proposeTranslation`
        // records the new hold before it writes the new text, so text read
        // here under this hold is this proposal's own.
        const current = await this.findProposal(id, language);
        if (current?.holdId !== proposal.holdId) {
            throw new ContentError('superseded', `A newer "${language}" translation was proposed while this one was being approved; nothing was changed`);
        }
        await entry.translation.writeTranslation(id, language, record.values);
        const now = new Date();
        await this.collection().updateOne(
            { contentId: id, language },
            {
                $set: {
                    typeId: entry.type.typeId,
                    sourceHash: proposal.sourceHash,
                    updatedAt: now,
                    updatedBy: proposal.proposedBy,
                    ...(proposal.custom !== undefined ? { custom: proposal.custom } : {})
                },
                $setOnInsert: { published: false, createdAt: now, createdBy: proposal.proposedBy }
            },
            { upsert: true }
        );
        await this.discardProposal(entry, id, language, proposal.holdId);
        await this.notifyChanged(entry, id, language);

        return;
    }

    /**
     * Drop a proposal's review state and its held text. The text is cleared
     * only when this hold was still the current one, so a newer proposal that
     * replaced it in the meantime keeps its text.
     *
     * @param entry - The translatable type.
     * @param id - Core content id of the item.
     * @param language - Language code of the proposal.
     * @param holdId - The hold being dropped.
     */
    private async discardProposal(entry: ITranslatableEntry, id: string, language: string, holdId: string): Promise<void> {
        const removed = await this.proposalCollection().deleteOne({ contentId: id, language, holdId });
        if (removed.deletedCount > 0) {
            await entry.translation.proposals?.clear(id, language);
        }

        return;
    }

    /**
     * Close any proposal open for a language after a curator changed the
     * translation directly, so approving the older proposal later cannot
     * overwrite or undo what the curator did. Its queue item is rejected in
     * the curator's name. A failure to close the queue item is logged rather
     * than thrown, because the proposal itself is already gone and the queue
     * item can no longer decide anything.
     *
     * @param entry - The translatable type.
     * @param id - Core content id of the item.
     * @param language - Language code of the translation.
     * @param actor - The curator whose change replaced the proposal.
     */
    private async supersedeProposal(entry: ITranslatableEntry, id: string, language: string, actor: IContentActor): Promise<void> {
        const proposal = await this.findProposal(id, language);
        if (proposal) {
            await this.discardProposal(entry, id, language, proposal.holdId);
            const curation = this.deps.getCuration();
            if (proposal.curationItemId && curation) {
                await this.closeQueueItem(curation, proposal.curationItemId, actor.id);
            }
            this.deps.logger.info({ typeId: entry.type.typeId, id, language, actor: actor.id }, 'Translation proposal closed by a curator change');
        }

        return;
    }

    /**
     * Reject a queue item whose proposal has already been replaced or
     * dropped. The rejection reaches `applyProposalDecision`, which finds no
     * matching hold and changes nothing, so this only closes the item.
     *
     * @param curation - The live curation service.
     * @param curationItemId - The queue item to close.
     * @param decidedBy - Recorded as the decider.
     */
    private async closeQueueItem(curation: ICurationService, curationItemId: string, decidedBy: string): Promise<void> {
        try {
            await curation.reject(curationItemId, decidedBy);
        } catch (error) {
            this.deps.logger.warn({ error, curationItemId }, 'Failed to close a superseded translation proposal in the curation queue');
        }

        return;
    }

    /**
     * Read the parts of a proposal's queue ref.
     *
     * @param ref - The queue item's ref.
     * @returns The type, item, language, and hold it names.
     */
    private parseProposalRef(ref: Record<string, unknown>): { typeId: string; id: string; language: string; holdId: string } {
        return {
            typeId: String(ref.typeId ?? ''),
            id: String(ref.id ?? ''),
            language: String(ref.language ?? ''),
            holdId: typeof ref.holdId === 'string' ? ref.holdId : ''
        };
    }

    /**
     * Resolve a registered type that takes part in translation.
     *
     * @param typeId - The managed content type id.
     * @returns The type and its translation side.
     * @throws ContentError `unknown-type` when the type is not registered or not translatable.
     */
    private requireTranslatable(typeId: string): ITranslatableEntry {
        const type = this.deps.getType(typeId);
        if (!type?.translation) {
            throw new ContentError('unknown-type', `No translatable managed content type registered for '${typeId}'`);
        }

        return { type, translation: type.translation };
    }

    /**
     * List the registered types that take part in translation, read from the
     * registry on every call so a plugin's type is included only while it is
     * registered.
     *
     * @returns Each translatable type with its translation side, in registration order.
     */
    private listTranslatableEntries(): ITranslatableEntry[] {
        const entries: ITranslatableEntry[] = [];
        for (const type of this.deps.listTypes()) {
            if (type.translation) {
                entries.push({ type, translation: type.translation });
            }
        }

        return entries;
    }

    /**
     * Refuse a translation write from anyone but a curator. Translations are
     * not reviewed, so letting anyone else write one would put unchecked text
     * in front of visitors.
     *
     * @param actor - Who is writing.
     * @param entry - The type, named in the refusal.
     * @throws ContentError `forbidden` for a non-curator.
     */
    private requireCurator(actor: IContentActor, entry: ITranslatableEntry): void {
        if (!actor.isCurator) {
            throw new ContentError('forbidden', `Only a curator may change translations of a ${entry.type.label}`);
        }

        return;
    }

    /**
     * Check a translation's language code. The item itself is the default
     * language, so a translation into it would compete with the item for the
     * same address.
     *
     * @param language - The caller's language code.
     * @throws Error when it is malformed or the default language.
     */
    private requireLanguage(language: string): void {
        if (!LANGUAGE_CODE_PATTERN.test(language)) {
            throw new ContentTranslationInputError(`"${language}" is not a valid language code`);
        }
        if (language === DEFAULT_LANGUAGE) {
            throw new ContentTranslationInputError(`The item itself is the "${DEFAULT_LANGUAGE}" version; a translation needs another language`);
        }

        return;
    }

    /**
     * Check the language a status filter is judged against. Every state but
     * `all` describes a translation into one language, so the filter means
     * nothing without one.
     *
     * @param language - The caller's language code.
     * @param status - The filter, named in the refusal.
     * @returns The checked language code.
     * @throws Error when the language is absent, malformed, or the default language.
     */
    private requireFilterLanguage(language: string | undefined, status: ContentTranslationFilter): string {
        if (language === undefined || language === '') {
            throw new ContentTranslationInputError(`The "${status}" status filter needs a language to judge items against`);
        }
        this.requireLanguage(language);

        return language;
    }

    /**
     * Confirm an item exists and is not deleted before writing to it.
     *
     * @param entry - The managed type.
     * @param id - Core content id of the item.
     * @throws ContentError `not-found` or `deleted`.
     */
    private async requireLiveItem(entry: ITranslatableEntry, id: string): Promise<void> {
        const [item] = await this.deps.reader.readAdmin(entry.type.typeId, [id]);
        if (!item) {
            throw new ContentError('not-found', `No ${entry.type.label} with id ${id}`);
        }
        if (item.deletedAt) {
            throw new ContentError('deleted', `The ${entry.type.label} is deleted; restore it before translating it`);
        }

        return;
    }

    /** Load a translation's state, or null when the item has no translation into that language. */
    private async findState(id: string, language: string): Promise<IContentTranslationStateDocument | null> {
        return this.collection().findOne({ contentId: id, language }, { projection: { _id: 0 } });
    }

    /**
     * Load a translation's state that the caller expects to exist.
     *
     * @param id - Core content id of the item.
     * @param language - Language code of the translation.
     * @returns The state.
     * @throws ContentError `not-found` when there is no such translation.
     */
    private async requireState(id: string, language: string): Promise<IContentTranslationStateDocument> {
        const state = await this.findState(id, language);
        if (!state) {
            throw new ContentError('not-found', `This item has no translation into "${language}"`);
        }

        return state;
    }

    /**
     * Load the English text translators work from: the version visitors are
     * served, or the latest edit when no version is served yet. The editor,
     * the Suggest request, and the stale check all use this, so a translator
     * works from the same text the stale check compares with.
     *
     * @param entry - The managed type.
     * @param id - Core content id of the item.
     * @returns The item at that version.
     * @throws ContentError `not-found` when no item has that id.
     */
    private async loadEnglish(entry: ITranslatableEntry, id: string): Promise<IContent> {
        const [served] = await this.deps.reader.readPublic(entry.type.typeId, [id]);
        const [latest] = served ? [served] : await this.deps.reader.readAdmin(entry.type.typeId, [id]);
        if (!latest) {
            throw new ContentError('not-found', `No ${entry.type.label} with id ${id}`);
        }

        return latest;
    }

    /** Fingerprint (SHA-256 hex digest) the English text a translation is written against. */
    private async englishHash(entry: ITranslatableEntry, id: string): Promise<string> {
        const english = entry.translation.extractTranslatable(await this.loadEnglish(entry, id));

        return this.hashValues(entry.translation.translatableFields, english);
    }

    /**
     * Load a batch of items at the English version translators work from, in
     * two reads, by the same rule `loadEnglish` applies one item at a time:
     * the version visitors are served, else the latest edit.
     *
     * @param entry - The managed type.
     * @param ids - Core content ids of the items.
     * @returns Each found item, keyed by content id.
     */
    private async loadEnglishItems(entry: ITranslatableEntry, ids: ReadonlyArray<string>): Promise<Map<string, IContent>> {
        const items = new Map<string, IContent>();
        if (ids.length > 0) {
            const served = await this.deps.reader.readPublic(entry.type.typeId, ids);
            const servedIds = new Set(served.map((item) => item.id));
            const unserved = ids.filter((id) => !servedIds.has(id));
            const latest = unserved.length > 0 ? await this.deps.reader.readAdmin(entry.type.typeId, unserved) : [];
            for (const item of [...served, ...latest]) {
                items.set(item.id, item);
            }
        }

        return items;
    }

    /**
     * Fingerprint the English text of a batch of items, so the stale flag of
     * many translations is worked out from one batched read.
     *
     * @param entry - The managed type.
     * @param ids - Core content ids of the items.
     * @returns Each found item's fingerprint, keyed by content id.
     */
    private async englishHashes(entry: ITranslatableEntry, ids: ReadonlyArray<string>): Promise<Map<string, string>> {
        const hashes = new Map<string, string>();
        for (const [id, item] of await this.loadEnglishItems(entry, ids)) {
            hashes.set(id, this.hashValues(entry.translation.translatableFields, entry.translation.extractTranslatable(item)));
        }

        return hashes;
    }

    /**
     * Build the status of every translation and open proposal of a batch of
     * items, the one rule behind the admin lists' badges, the Content tab's
     * filter, and the Languages tab's counts. The states and proposals come
     * from core's collections in one query each. English text is read only
     * for items with a translation that is not custom, since a custom
     * translation is never stale whatever the English says.
     *
     * @param entry - The translatable type the items belong to.
     * @param ids - Core content ids of the items.
     * @returns Each item's statuses, ordered by language, keyed by content id.
     *   Items with neither a translation nor a proposal are left out.
     */
    private async collectStatuses(
        entry: ITranslatableEntry,
        ids: ReadonlyArray<string>
    ): Promise<Map<string, IContentTranslationStatus[]>> {
        const wanted = [...ids];
        const states = wanted.length > 0
            ? await this.collection().find({ contentId: { $in: wanted } }).toArray()
            : [];
        const proposals = wanted.length > 0
            ? await this.proposalCollection().find({ contentId: { $in: wanted } }, { projection: { contentId: 1, language: 1 } }).toArray()
            : [];
        const proposed = new Set(proposals.map((proposal) => `${proposal.contentId}\u0000${proposal.language}`));
        const tracking = Array.from(new Set(states.filter((state) => state.custom !== true).map((state) => state.contentId)));
        const englishHashes = await this.englishHashes(entry, tracking);

        const summary = new Map<string, IContentTranslationStatus[]>();
        const saved = new Set<string>();
        for (const state of states) {
            const key = `${state.contentId}\u0000${state.language}`;
            saved.add(key);
            const statuses = summary.get(state.contentId) ?? [];
            statuses.push({
                language: state.language,
                published: state.published,
                stale: isStale(state, englishHashes.get(state.contentId)),
                custom: state.custom === true,
                deleted: Boolean(state.deletedAt),
                saved: true,
                proposalPending: proposed.has(key)
            });
            summary.set(state.contentId, statuses);
        }
        // A proposal into a language with no saved translation still belongs
        // in the list, so an operator sees there is something to review.
        for (const proposal of proposals) {
            if (!saved.has(`${proposal.contentId}\u0000${proposal.language}`)) {
                const statuses = summary.get(proposal.contentId) ?? [];
                statuses.push({
                    language: proposal.language,
                    published: false,
                    stale: false,
                    custom: false,
                    deleted: false,
                    saved: false,
                    proposalPending: true
                });
                summary.set(proposal.contentId, statuses);
            }
        }
        for (const statuses of summary.values()) {
            statuses.sort((a, b) => a.language.localeCompare(b.language));
        }

        return summary;
    }

    /**
     * Read the core rows of a type's live items, most recently changed first,
     * and report whether the cap left any of them out. `list` orders by
     * creation, so the rows are read in batches and sorted here by
     * `updatedAt`. Only core rows are read, never the type's own storage. At
     * most `MAX_CONTENT_TRANSLATION_SCAN` rows are read; a type holding more
     * is represented by its most recently created items, and a warning is
     * logged. The caller carries `truncated` out to the admin page, because a
     * logged warning does not tell the administrator reading the list and the
     * counts that either one is short.
     *
     * @param entry - The translatable type to scan.
     * @returns The type's live core rows, most recently changed first, with
     *   `truncated` set when the type holds more items than one scan reads.
     */
    private async scanLiveItems(entry: ITranslatableEntry): Promise<IScannedItems> {
        const typeId = entry.type.typeId;
        const total = await this.deps.reader.count({ typeId });
        const wanted = Math.min(total, MAX_CONTENT_TRANSLATION_SCAN);
        const rows = new Map<string, IContent>();
        let skip = 0;
        let more = wanted > 0;
        while (more) {
            const batch = await this.deps.reader.list({ typeId, limit: Math.min(SCAN_BATCH_SIZE, wanted - skip), skip });
            for (const row of batch) {
                rows.set(row.id, row);
            }
            skip += batch.length;
            more = batch.length > 0 && skip < wanted;
        }
        const truncated = total > MAX_CONTENT_TRANSLATION_SCAN;
        if (truncated) {
            this.deps.logger.warn(
                { typeId, total, scanned: rows.size, cap: MAX_CONTENT_TRANSLATION_SCAN },
                'Translatable type holds more items than one translation listing reads; the oldest are left out of the Content tab and the language counts'
            );
        }

        return { rows: [...rows.values()].sort(byMostRecentlyChanged), truncated };
    }

    /**
     * Build one row of the Content tab: enough to recognise the item, open
     * its address, and see its languages, without reading translated text.
     *
     * @param entry - The translatable type the item belongs to.
     * @param row - The item's core row, which supplies its last change.
     * @param english - The item at the version translators work from, for its
     *   public path; undefined when the type returned no record for it.
     * @param statuses - The item's translation statuses, ordered by language.
     * @returns The listed item.
     */
    private async describeItem(
        entry: ITranslatableEntry,
        row: IContent,
        english: IContent | undefined,
        statuses: IContentTranslationStatus[]
    ): Promise<IContentTranslationItem> {
        const [publicPath] = english ? entry.translation.listPublicPaths(english).filter(isExactPublicPath) : [];

        return {
            contentId: row.id,
            title: await this.describeTitle(entry, row.id),
            publicPath: publicPath ?? null,
            updatedAt: new Date(row.updatedAt).toISOString(),
            statuses
        };
    }

    /**
     * Read an item's title from its type's `describe`, the way the curation
     * queue names it. A type's `describe` can read storage and is plugin
     * code, so a failure is logged and the content id shown instead, rather
     * than one item breaking the whole list.
     *
     * @param entry - The translatable type the item belongs to.
     * @param id - Core content id of the item; managed types take `{ id }` as the ref.
     * @returns The title, or the content id when the type gives none.
     */
    private async describeTitle(entry: ITranslatableEntry, id: string): Promise<string> {
        let title = id;
        try {
            const descriptor = await entry.type.describe({ id });
            if (typeof descriptor?.title === 'string' && descriptor.title.trim() !== '') {
                title = descriptor.title;
            }
        } catch (error) {
            this.deps.logger.warn({ error, typeId: entry.type.typeId, id }, 'Content type failed to describe an item for the translation list; showing its id');
        }

        return title;
    }

    /**
     * Fingerprint the translatable text, so two loads of the same English
     * always produce the same value and any change to it produces another.
     * `url` fields are left out: changing an image is not a change a
     * translator has to follow. The values are hashed as one object in field
     * order, so a type that appends a field changes every fingerprint once
     * and a type that keeps its fields keeps its fingerprints.
     *
     * @param fields - The type's translatable fields.
     * @param values - The values to fingerprint.
     * @returns A SHA-256 hex digest.
     */
    private hashValues(fields: ReadonlyArray<ITranslatableField>, values: TranslationValues): string {
        const text: TranslationValues = {};
        for (const field of fields) {
            if (field.kind !== 'url') {
                text[field.name] = values[field.name] ?? (field.kind === 'string-list' ? [] : '');
            }
        }

        return createHash('sha256').update(JSON.stringify(text)).digest('hex');
    }

    /**
     * Check a caller's values against the type's field list and reduce them
     * to exactly the declared fields. Single-line text and lists are trimmed;
     * Markdown and multi-line text keep their whitespace.
     *
     * @param fields - The type's translatable fields.
     * @param raw - The caller's values.
     * @returns One value per declared field.
     * @throws Error when a value has the wrong shape or a required one is empty.
     */
    private validateValues(fields: ReadonlyArray<ITranslatableField>, raw: unknown): TranslationValues {
        const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
        const values: TranslationValues = {};
        for (const field of fields) {
            const value = input[field.name];
            let empty: boolean;
            if (field.kind === 'string-list') {
                if (value !== undefined && !(Array.isArray(value) && value.every((entry) => typeof entry === 'string'))) {
                    throw new ContentTranslationInputError(`${field.label} must be a list of text`);
                }
                const list = ((value as string[] | undefined) ?? []).map((entry) => entry.trim()).filter((entry) => entry !== '');
                values[field.name] = list;
                empty = list.length === 0;
            } else {
                if (value !== undefined && typeof value !== 'string') {
                    throw new ContentTranslationInputError(`${field.label} must be text`);
                }
                const text = typeof value === 'string' ? value : '';
                values[field.name] = field.kind === 'text' || field.kind === 'url' ? text.trim() : text;
                empty = text.trim() === '';
            }
            if (field.required && empty) {
                throw new ContentTranslationInputError(`${field.label} is required`);
            }
        }

        return values;
    }

    /**
     * Tell the content type and the localization snapshot that a translation
     * changed. A failure in the type's cache handling is logged, not thrown,
     * because the change itself is already stored.
     *
     * @param entry - The managed type.
     * @param id - Core content id of the item.
     * @param language - Language code of the translation.
     */
    private async notifyChanged(entry: ITranslatableEntry, id: string, language: string): Promise<void> {
        try {
            await entry.translation.onTranslationChanged(id, language);
        } catch (error) {
            this.deps.logger.warn({ error, typeId: entry.type.typeId, id, language }, 'Content type failed to react to a translation change');
        }
        this.deps.onRoutesChanged();

        return;
    }

    /**
     * Load one translation for returning from a write.
     *
     * @param entry - The managed type.
     * @param id - Core content id of the item.
     * @param language - Language code of the translation.
     * @param englishHash - Fingerprint of the English text as it is now.
     * @returns The translation.
     */
    private async readOne(
        entry: ITranslatableEntry,
        id: string,
        language: string,
        englishHash: string
    ): Promise<IContentTranslation> {
        const state = await this.requireState(id, language);
        const records = await entry.translation.readTranslations([{ id, language }]);

        return this.toTranslation(state, records, englishHash);
    }

    /**
     * Join a translation's state with its stored values.
     *
     * @param state - The state core keeps.
     * @param records - Values the content type returned; the matching one is used.
     * @param englishHash - Fingerprint of the English text as it is now.
     * @returns The translation, flagged stale when it was written against
     *   different English text and is not custom.
     */
    private toTranslation(
        state: IContentTranslationStateDocument,
        records: ReadonlyArray<ITranslationValueRecord>,
        englishHash: string
    ): IContentTranslation {
        const record = records.find((candidate) => candidate.id === state.contentId && candidate.language === state.language);

        return {
            typeId: state.typeId,
            contentId: state.contentId,
            language: state.language,
            values: record?.values ?? {},
            published: state.published,
            stale: isStale(state, englishHash),
            custom: state.custom === true,
            englishChanged: state.sourceHash !== englishHash,
            ...(state.deletedAt ? { deletedAt: state.deletedAt } : {}),
            createdAt: state.createdAt,
            createdBy: state.createdBy,
            updatedAt: state.updatedAt,
            updatedBy: state.updatedBy
        };
    }

    /**
     * Run one of the `content.before*` veto hooks for a translation write.
     *
     * @param descriptor - The hook to run.
     * @param context - What is about to happen, with `language` set.
     * @throws ContentError `vetoed` when a handler aborts.
     */
    private async runVeto(
        descriptor: HookDescriptor<IContentWriteContext, void, 'series'>,
        context: IContentWriteContext
    ): Promise<void> {
        await runContentVeto(this.deps.hookRegistry, descriptor, context);

        return;
    }
}
