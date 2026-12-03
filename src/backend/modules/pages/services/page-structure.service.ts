/**
 * @fileoverview The page structure: where each CMS page sits in the site.
 *
 * The structure is a list of roots, such as Articles and Tools, each holding
 * an ordered list of pages by core content id. It is the one source for a
 * page's breadcrumb trail and for the cards on a root's landing page, so
 * neither depends on the page's address. A page moved to another slug keeps
 * its place, and a page at any address can be listed under any root.
 *
 * - A page is placed under at most one root, because it has one trail.
 * - A root either serves its own landing page, listing its pages as cards, or
 *   points at an address another component serves, such as the Tools menu's
 *   `/tools`, and then only supplies the breadcrumb step.
 * - Placement is site organization set by an admin. It is not page content,
 *   so it is stored outside the page document and is not held for review.
 * - A proposed page may name its root, and is then placed there once, when it
 *   is created. That placement shows nothing to visitors until a curator
 *   approves the page, because trails and landing pages only describe pages
 *   visitors can reach.
 */

import { randomUUID } from 'node:crypto';
import type { Collection } from 'mongodb';
import type {
    IDatabaseService,
    IPageService,
    IPageStructureLanding,
    IPageStructureLandingCard,
    IPageStructurePageSummary,
    IPageStructureRootInput,
    IPageStructureRootView,
    IPageStructureService,
    IPageTrailStep,
    IPageTranslationService,
    IPublicPage,
    ISystemLogService
} from '@/types';
import { DEFAULT_LANGUAGE, LANGUAGE_CODE_PATTERN, SEARCH_TITLE_LIMITS } from '@/types';
import type { IPageStructureRootDocument } from '../database/index.js';
import { PAGE_STRUCTURE_ROOTS_COLLECTION } from '../database/index.js';
import { PageStructureError } from './PageStructureError.js';

/** Longest name a root may have. It is drawn as a breadcrumb step and a page heading. */
const MAX_ROOT_LABEL_LENGTH = 80;

/** Longest address a root may have, the same limit a proposed page slug has. */
const MAX_ROOT_URL_LENGTH = 120;

/** Longest description a root may have, the same limit a page description has. */
const MAX_ROOT_DESCRIPTION_LENGTH = 500;

/** Most pages one root may hold, so a landing page stays a page a visitor can scan. */
const MAX_PAGES_PER_ROOT = 200;

/** Gap left between the `order` values of roots created without one, so a root can be slotted between two others. */
const ROOT_ORDER_STEP = 10;

/**
 * A root address: one or more parts of lowercase letters, digits, and
 * hyphens, each starting with `/`. The home page `/` does not match, because
 * the home step is already the start of every trail.
 */
const ROOT_URL_PATTERN = /^(\/[a-z0-9]+(-[a-z0-9]+)*)+$/;

/**
 * The page-service calls the structure makes. Declared narrowly so the
 * structure depends on what it uses rather than the whole service.
 */
export type IPageStructurePageAccess = Pick<
    IPageService,
    'getPageById' | 'getPublicPages' | 'findPageHoldingSlug' | 'isSlugBlacklisted'
>;

/** The one translation read a translated landing page needs. */
export type IPageStructureTranslationAccess = Pick<IPageTranslationService, 'getPublicTranslationMetadata'>;

/** Collaborators wired once at bootstrap. */
export interface IPageStructureServiceDependencies {
    /** Core database holding the roots collection. */
    database: IDatabaseService;
    /** Reads pages, both the latest edit for the admin view and the version visitors are served. */
    pages: IPageStructurePageAccess;
    /** Reads a served page's translated title and description for a translated landing page. */
    translations: IPageStructureTranslationAccess;
    /** The pages module's logger, so structure changes reach its Logs tab. */
    logger: ISystemLogService;
}

/**
 * Singleton implementing `IPageStructureService`.
 *
 * Singleton because it is a public API over shared state, configured once at
 * bootstrap and consumed by the admin and public page routes. It keeps no
 * copy of the roots in memory: the collection holds a handful of documents,
 * and reading it on each call means a change made by a migration is seen at
 * once.
 */
export class PageStructureService implements IPageStructureService {
    private static instance: PageStructureService | null = null;

    private readonly database: IDatabaseService;
    private readonly roots: Collection<IPageStructureRootDocument>;
    private readonly pages: IPageStructurePageAccess;
    private readonly translations: IPageStructureTranslationAccess;
    private readonly logger: ISystemLogService;

    /** Private so construction only happens through `setDependencies`. */
    private constructor(deps: IPageStructureServiceDependencies) {
        this.database = deps.database;
        this.roots = deps.database.getCollection<IPageStructureRootDocument>(PAGE_STRUCTURE_ROOTS_COLLECTION);
        this.pages = deps.pages;
        this.translations = deps.translations;
        this.logger = deps.logger;
    }

    /**
     * Configure the singleton. The first call wins.
     *
     * @param deps - Bootstrap-wired collaborators.
     */
    public static setDependencies(deps: IPageStructureServiceDependencies): void {
        if (!PageStructureService.instance) {
            PageStructureService.instance = new PageStructureService(deps);
        }
    }

    /**
     * Return the configured singleton.
     *
     * @returns The page structure service.
     * @throws When `setDependencies` has not run yet.
     */
    public static getInstance(): PageStructureService {
        if (!PageStructureService.instance) {
            throw new Error('PageStructureService.setDependencies() must be called before getInstance()');
        }

        return PageStructureService.instance;
    }

    /**
     * Drop the singleton so each test builds a fresh service against its own mocks.
     */
    public static resetForTests(): void {
        PageStructureService.instance = null;
    }

    /**
     * Create the unique indexes the roots collection relies on: one root per
     * id and one root per address. Called once from the module's `init()`;
     * safe to repeat.
     *
     * @returns Resolves once both indexes exist.
     */
    async ensureIndexes(): Promise<void> {
        await this.database.createIndex(PAGE_STRUCTURE_ROOTS_COLLECTION, { rootId: 1 }, { unique: true });
        await this.database.createIndex(PAGE_STRUCTURE_ROOTS_COLLECTION, { url: 1 }, { unique: true });

        return;
    }

    // ============================================================================
    // Admin: reading and editing the structure
    // ============================================================================

    /** @inheritdoc */
    async listRoots(): Promise<IPageStructureRootView[]> {
        const docs = await this.loadRoots();

        return Promise.all(docs.map((doc) => this.toView(doc)));
    }

    /** @inheritdoc */
    async createRoot(input: IPageStructureRootInput): Promise<IPageStructureRootView> {
        const existing = await this.loadRoots();
        const label = this.validateLabel(input?.label);
        const url = this.validateUrl(input?.url);
        const description = this.validateDescription(input?.description ?? '');
        const seoTitle = this.validateSeoTitle(input?.seoTitle ?? '');
        const servesLandingPage = this.validateFlag(input?.servesLandingPage ?? true, 'servesLandingPage');
        const order = input?.order === undefined
            ? existing.reduce((highest, root) => Math.max(highest, root.order), 0) + ROOT_ORDER_STEP
            : this.validateOrder(input.order);

        await this.assertAddressUsable(url, servesLandingPage, existing, null);

        const now = new Date();
        const doc: IPageStructureRootDocument = {
            rootId: randomUUID(),
            label,
            url,
            description,
            seoTitle,
            servesLandingPage,
            order,
            pageIds: [],
            createdAt: now,
            updatedAt: now
        };
        await this.roots.insertOne(doc);
        this.logger.info({ rootId: doc.rootId, url }, 'Page structure root created');

        return this.toView(doc);
    }

    /** @inheritdoc */
    async updateRoot(id: string, patch: Partial<IPageStructureRootInput>): Promise<IPageStructureRootView> {
        const existing = await this.loadRoots();
        const current = this.requireRoot(existing, id);
        const next: IPageStructureRootDocument = {
            ...current,
            label: patch?.label === undefined ? current.label : this.validateLabel(patch.label),
            url: patch?.url === undefined ? current.url : this.validateUrl(patch.url),
            description: patch?.description === undefined ? current.description : this.validateDescription(patch.description),
            seoTitle: patch?.seoTitle === undefined ? current.seoTitle : this.validateSeoTitle(patch.seoTitle),
            servesLandingPage: patch?.servesLandingPage === undefined
                ? current.servesLandingPage
                : this.validateFlag(patch.servesLandingPage, 'servesLandingPage'),
            order: patch?.order === undefined ? current.order : this.validateOrder(patch.order),
            updatedAt: new Date()
        };

        // The address rules are checked again only when the address or the
        // landing page switch changes, so an unrelated edit to a root is not
        // refused because a page took its address since.
        if (next.url !== current.url || next.servesLandingPage !== current.servesLandingPage) {
            await this.assertAddressUsable(next.url, next.servesLandingPage, existing, current.rootId);
        }

        await this.roots.updateOne(
            { rootId: current.rootId },
            {
                $set: {
                    label: next.label,
                    url: next.url,
                    description: next.description,
                    seoTitle: next.seoTitle ?? '',
                    servesLandingPage: next.servesLandingPage,
                    order: next.order,
                    updatedAt: next.updatedAt
                }
            }
        );
        this.logger.info({ rootId: current.rootId, url: next.url }, 'Page structure root updated');

        return this.toView(next);
    }

    /** @inheritdoc */
    async deleteRoot(id: string): Promise<void> {
        const current = this.requireRoot(await this.loadRoots(), id);
        await this.roots.deleteOne({ rootId: current.rootId });
        this.logger.info({ rootId: current.rootId, url: current.url, pages: current.pageIds.length }, 'Page structure root deleted');

        return;
    }

    /** @inheritdoc */
    async setRootPages(id: string, pageIds: ReadonlyArray<string>): Promise<IPageStructureRootView> {
        const existing = await this.loadRoots();
        const current = this.requireRoot(existing, id);
        const wanted = this.validatePageIds(pageIds);

        // Only pages being added are looked up. A page already under the root
        // was checked when it was added, and refusing the whole save because
        // one of them has since become unreadable would stop the admin from
        // reordering or removing the others.
        const added = wanted.filter((pageId) => !current.pageIds.includes(pageId));
        const found = await Promise.all(added.map((pageId) => this.pages.getPageById(pageId)));
        const missing = added.filter((_pageId, index) => !found[index]);
        if (missing.length > 0) {
            throw new PageStructureError('invalid', `No page has the id ${missing.join(', ')}`);
        }

        // A page has one place, so saving it here takes it out of any other
        // root. This root is written first, and the others are then narrowed
        // with `$pull`, which acts on the list as stored when the write lands
        // rather than on the `existing` snapshot. Writing a whole array
        // computed from that snapshot into another root would undo an edit to
        // that root made since the read, and removing by snapshot would miss
        // a page another save had just placed elsewhere, leaving it on two
        // landing pages with one trail chosen arbitrarily. The filter leaves
        // a root holding none of these pages untouched, so its `updatedAt`
        // does not move for nothing.
        const now = new Date();
        await this.roots.updateOne({ rootId: current.rootId }, { $set: { pageIds: wanted, updatedAt: now } });

        const others = existing.filter((root) => root.rootId !== current.rootId);
        for (const other of others) {
            await this.roots.updateOne(
                { rootId: other.rootId, pageIds: { $in: wanted } },
                { $pull: { pageIds: { $in: wanted } }, $set: { updatedAt: now } }
            );
        }
        this.logger.info({ rootId: current.rootId, url: current.url, pages: wanted.length }, 'Page structure root pages set');

        return this.toView({ ...current, pageIds: wanted, updatedAt: now });
    }

    // ============================================================================
    // Placing a newly proposed page
    // ============================================================================

    /** @inheritdoc */
    async placeUnderRoot(rootUrl: string, pageId: string): Promise<IPageTrailStep | null> {
        const roots = await this.loadRoots();
        const holder = roots.find((candidate) => candidate.pageIds.includes(pageId));
        const target = roots.find((candidate) => candidate.url === rootUrl);
        let placed: IPageStructureRootDocument | null = holder ?? null;

        if (!holder && !target) {
            this.logger.info({ rootUrl, pageId }, 'No page structure root has the address a new page named; the page is left unplaced');
        } else if (!holder && target && target.pageIds.length >= MAX_PAGES_PER_ROOT) {
            this.logger.warn({ rootId: target.rootId, url: target.url, pageId }, 'Page structure root is full; the new page is left unplaced');
        } else if (!holder && target && !(await this.pages.getPageById(pageId))) {
            this.logger.warn({ rootId: target.rootId, url: target.url, pageId }, 'No page has the id to place; the page structure is unchanged');
        } else if (!holder && target) {
            // `$push` adds to the list as it is when the write lands, so an
            // admin reordering the root at the same moment does not lose the
            // new page to a list read before it was added.
            await this.roots.updateOne(
                { rootId: target.rootId },
                { $push: { pageIds: pageId }, $set: { updatedAt: new Date() } }
            );
            this.logger.info({ rootId: target.rootId, url: target.url, pageId }, 'New page placed under a page structure root');
            placed = target;
        }

        return placed ? { label: placed.label, url: placed.url } : null;
    }

    /** @inheritdoc */
    async listRootSteps(): Promise<IPageTrailStep[]> {
        const roots = await this.loadRoots();

        return roots.map((root) => ({ label: root.label, url: root.url }));
    }

    // ============================================================================
    // Public: trails and landing pages
    // ============================================================================

    /** @inheritdoc */
    async getTrail(pageId: string | undefined): Promise<IPageTrailStep[]> {
        const roots = pageId ? await this.loadRoots() : [];
        const root = roots.find((candidate) => candidate.pageIds.includes(pageId as string));

        return root ? [{ label: root.label, url: root.url }] : [];
    }

    /** @inheritdoc */
    async getLanding(url: string, language: string): Promise<IPageStructureLanding | null> {
        const roots = await this.loadRoots();
        const root = roots.find((candidate) => candidate.servesLandingPage && candidate.url === url);
        const cards = root ? await this.loadCards(root, language) : [];

        // A landing page with nothing to list is not served, so the address
        // answers 404 instead of an empty page a search engine could index.
        return root && cards.length > 0
            ? { label: root.label, url: root.url, description: root.description, seoTitle: root.seoTitle ?? '', cards }
            : null;
    }

    /** @inheritdoc */
    async listLandingAddresses(): Promise<Array<{ url: string; updatedAt: string }>> {
        const roots = (await this.loadRoots()).filter((root) => root.servesLandingPage);
        const cardsByRoot = await Promise.all(roots.map((root) => this.loadCards(root, DEFAULT_LANGUAGE)));
        const addresses: Array<{ url: string; updatedAt: string }> = [];
        roots.forEach((root, index) => {
            const cards = cardsByRoot[index];
            if (cards.length > 0) {
                // ISO 8601 times in UTC sort as text, so the newest is the largest.
                const newest = cards.reduce((latest, card) => (card.updatedAt > latest ? card.updatedAt : latest), cards[0].updatedAt);
                addresses.push({ url: root.url, updatedAt: newest });
            }
        });

        return addresses;
    }

    // ============================================================================
    // Private helpers
    // ============================================================================

    /**
     * Read every root in display order. The collection holds a handful of
     * documents, so one unfiltered read serves every lookup the service makes.
     *
     * @returns The roots, lowest `order` first, ties in label order.
     */
    private async loadRoots(): Promise<IPageStructureRootDocument[]> {
        const docs = await this.roots.find({}).toArray();

        return [...docs].sort((a, b) => a.order - b.order || a.label.localeCompare(b.label));
    }

    /**
     * Find a root by id or refuse the request.
     *
     * @param roots - Every root, as `loadRoots` returned them.
     * @param id - The root id named in the request.
     * @returns The root.
     * @throws PageStructureError with code `not-found` when no root has that id.
     */
    private requireRoot(roots: IPageStructureRootDocument[], id: string): IPageStructureRootDocument {
        const root = roots.find((candidate) => candidate.rootId === id);
        if (!root) {
            throw new PageStructureError('not-found', 'That root no longer exists. Reload the page to see the current structure.');
        }

        return root;
    }

    /**
     * Build the cards of a root's landing page in one language.
     *
     * English cards come from the version of each page visitors are served.
     * In another language a card is kept only when its page has a published
     * translation into it, because the card's link would otherwise lead to
     * an address that answers 404.
     *
     * @param root - The root whose pages are listed.
     * @param language - The language the landing page is asked for in.
     * @returns The cards in the root's page order; empty for an unusable language code.
     */
    private async loadCards(root: IPageStructureRootDocument, language: string): Promise<IPageStructureLandingCard[]> {
        const served = (await this.pages.getPublicPages(root.pageIds)).filter((page): page is IPublicPage => page !== null);
        let cards: IPageStructureLandingCard[] = [];
        if (language === DEFAULT_LANGUAGE) {
            cards = served.map((page) => ({
                slug: page.slug,
                title: page.title,
                description: page.description,
                updatedAt: new Date(page.updatedAt).toISOString()
            }));
        } else if (LANGUAGE_CODE_PATTERN.test(language)) {
            const translated = await Promise.all(
                served.map((page) => this.translations.getPublicTranslationMetadata(page.slug, language))
            );
            served.forEach((page, index) => {
                const translation = translated[index];
                if (translation) {
                    cards.push({
                        slug: page.slug,
                        title: translation.title,
                        description: translation.description ?? '',
                        updatedAt: new Date(translation.updatedAt).toISOString()
                    });
                }
            });
        }

        return cards;
    }

    /**
     * Turn a root document into the view the Structure tab reads, with each
     * placed page's title, address, and whether visitors can reach it.
     *
     * @param doc - The root document.
     * @returns The root with its page summaries, in page order.
     */
    private async toView(doc: IPageStructureRootDocument): Promise<IPageStructureRootView> {
        const [latest, served] = await Promise.all([
            Promise.all(doc.pageIds.map((pageId) => this.pages.getPageById(pageId))),
            this.pages.getPublicPages(doc.pageIds)
        ]);
        const pages: IPageStructurePageSummary[] = [];
        doc.pageIds.forEach((pageId, index) => {
            const page = latest[index];
            if (page) {
                pages.push({
                    id: pageId,
                    title: page.title,
                    slug: page.slug,
                    status: page.deletedAt ? 'deleted' : served[index] ? 'served' : 'hidden'
                });
            } else {
                this.logger.warn({ rootId: doc.rootId, pageId }, 'Page structure names a page that cannot be read; left out of the view');
            }
        });

        return {
            id: doc.rootId,
            label: doc.label,
            url: doc.url,
            description: doc.description,
            seoTitle: doc.seoTitle ?? '',
            servesLandingPage: doc.servesLandingPage,
            order: doc.order,
            pages
        };
    }

    /**
     * Check that a root may use an address.
     *
     * Two roots may not share an address, and a reserved route such as
     * `/api` may not be used. A root that serves its own landing page also
     * may not take an address a CMS page holds, because the page route
     * serves the CMS page first and the landing page would never be shown.
     *
     * @param url - The validated address.
     * @param servesLandingPage - Whether the root serves its landing page itself.
     * @param roots - Every root, to find one already at the address.
     * @param ownId - The id of the root being changed, or null for a new root.
     * @throws PageStructureError with code `invalid` naming the conflict.
     */
    private async assertAddressUsable(
        url: string,
        servesLandingPage: boolean,
        roots: IPageStructureRootDocument[],
        ownId: string | null
    ): Promise<void> {
        const taken = roots.find((root) => root.url === url && root.rootId !== ownId);
        if (taken) {
            throw new PageStructureError('invalid', `The root "${taken.label}" already uses ${url}`);
        }
        if (await this.pages.isSlugBlacklisted(url)) {
            throw new PageStructureError('invalid', `${url} is a reserved address and cannot be a root`);
        }
        if (servesLandingPage && await this.pages.findPageHoldingSlug(url)) {
            throw new PageStructureError(
                'invalid',
                `A page already holds ${url}. Turn off "Serve the landing page" to use that page as the root's landing page, or choose another address.`
            );
        }

        return;
    }

    /**
     * Check a root's name.
     *
     * @param value - The name as sent.
     * @returns The trimmed name.
     * @throws PageStructureError when it is not text, is empty, or is too long.
     */
    private validateLabel(value: unknown): string {
        const label = typeof value === 'string' ? value.trim() : '';
        if (!label) {
            throw new PageStructureError('invalid', 'A root needs a name');
        }
        if (label.length > MAX_ROOT_LABEL_LENGTH) {
            throw new PageStructureError('invalid', `A root name can be at most ${MAX_ROOT_LABEL_LENGTH} characters`);
        }

        return label;
    }

    /**
     * Check a root's address. The address is refused rather than rewritten,
     * so the admin always sees the address that was saved.
     *
     * @param value - The address as sent.
     * @returns The trimmed address.
     * @throws PageStructureError when it is not a root-relative path of
     *   lowercase letters, digits, and hyphens, or is too long.
     */
    private validateUrl(value: unknown): string {
        const url = typeof value === 'string' ? value.trim() : '';
        if (!ROOT_URL_PATTERN.test(url)) {
            throw new PageStructureError(
                'invalid',
                'A root address must look like /articles: lowercase letters, digits, and hyphens, with / between parts'
            );
        }
        if (url.length > MAX_ROOT_URL_LENGTH) {
            throw new PageStructureError('invalid', `A root address can be at most ${MAX_ROOT_URL_LENGTH} characters`);
        }

        return url;
    }

    /**
     * Check a root's description.
     *
     * @param value - The description as sent.
     * @returns The trimmed description, which may be empty.
     * @throws PageStructureError when it is not text or is too long.
     */
    private validateDescription(value: unknown): string {
        if (typeof value !== 'string') {
            throw new PageStructureError('invalid', 'A root description must be text');
        }
        const description = value.trim();
        if (description.length > MAX_ROOT_DESCRIPTION_LENGTH) {
            throw new PageStructureError('invalid', `A root description can be at most ${MAX_ROOT_DESCRIPTION_LENGTH} characters`);
        }

        return description;
    }

    /**
     * Check a root's search title. Control characters are refused because the
     * value is written into the page's `<title>` tag, where a line break or
     * an invisible character would show in search results.
     *
     * @param value - The title as sent; empty clears it.
     * @returns The trimmed title, which may be empty.
     * @throws PageStructureError when it is not text, holds a control character, or is too long.
     */
    private validateSeoTitle(value: unknown): string {
        if (typeof value !== 'string') {
            throw new PageStructureError('invalid', 'A root search title must be text');
        }
        const seoTitle = value.trim();
        if (/[\x00-\x1F\x7F]/.test(seoTitle)) {
            throw new PageStructureError('invalid', 'A root search title may not contain control characters');
        }
        if (seoTitle.length > SEARCH_TITLE_LIMITS.max) {
            throw new PageStructureError('invalid', `A root search title can be at most ${SEARCH_TITLE_LIMITS.max} characters`);
        }

        return seoTitle;
    }

    /**
     * Check an on/off field, so a string such as `"false"` is refused
     * instead of being read as true.
     *
     * @param value - The value as sent.
     * @param field - The field's name, for the refusal message.
     * @returns The value.
     * @throws PageStructureError when it is not a boolean.
     */
    private validateFlag(value: unknown, field: string): boolean {
        if (typeof value !== 'boolean') {
            throw new PageStructureError('invalid', `${field} must be true or false`);
        }

        return value;
    }

    /**
     * Check a root's sort position.
     *
     * @param value - The position as sent.
     * @returns The position.
     * @throws PageStructureError when it is not a whole number in a safe range.
     */
    private validateOrder(value: unknown): number {
        if (typeof value !== 'number' || !Number.isInteger(value) || Math.abs(value) > 1_000_000) {
            throw new PageStructureError('invalid', 'A root order must be a whole number');
        }

        return value;
    }

    /**
     * Check the list of pages sent for a root.
     *
     * @param value - The list as sent.
     * @returns The content ids with repeats removed, first occurrence kept.
     * @throws PageStructureError when it is not a list of ids or is too long.
     */
    private validatePageIds(value: unknown): string[] {
        if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string' || !entry.trim())) {
            throw new PageStructureError('invalid', 'The pages of a root must be a list of page ids');
        }
        const unique = Array.from(new Set((value as string[]).map((entry) => entry.trim())));
        if (unique.length > MAX_PAGES_PER_ROOT) {
            throw new PageStructureError('invalid', `A root can hold at most ${MAX_PAGES_PER_ROOT} pages`);
        }

        return unique;
    }
}
