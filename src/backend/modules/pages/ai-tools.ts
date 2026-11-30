/**
 * @fileoverview AI tools over the CMS pages: three reads, plus an edit and a
 * new-page proposal that are always held for review.
 *
 * Pages are the admin-authored content at addresses such as `/about` or
 * `/guides/energy`. An agent answering a question about the site, or drafting
 * something that should agree with it, needs to find out which pages exist,
 * find the ones about a topic, and read them. These three tools cover that:
 *
 * - `pages-list`: every published page, most recently changed first, as a
 *   short summary with no body.
 * - `pages-search`: the same summaries, kept only where a literal text appears.
 * - `pages-get`: up to five pages in full, by content id, slug, or URL.
 *
 * All three see exactly what a visitor sees and nothing else. The visibility
 * rule lives in `IPageService.listPublicPages` and `getPublicPages`, which go
 * through the core content service, so drafts, edits still waiting for review,
 * and deleted pages never reach a tool. That is what lets the tools declare
 * `public` sensitivity: they can be granted to any MCP user and run in
 * scheduled prompts without exposing anything a visitor could not already read.
 *
 * `pages-propose-edit` changes an existing page and `pages-propose-page`
 * drafts a new one. They write through `IPageService.proposeEdit` and
 * `proposePage`, which apply the change as a non-curator, so core holds it in
 * the curation queue and visitors see nothing new until a curator approves it.
 *
 * `pages-propose-page` may also name the site section the new page belongs
 * under. A section is a root of the page structure, such as Articles, which
 * sets the page's breadcrumb trail and lists it on the section's landing
 * page. The tool checks the name against the roots that exist before it
 * creates anything.
 *
 * @module backend/modules/pages/ai-tools
 */

import type {
    IAiTool,
    IAiToolCapability,
    IAiToolRegistry,
    IPageService,
    IPageStructureService,
    IPublicPage,
    IServiceRegistry,
    ISystemLogService,
    ServiceWatchDisposer
} from '@/types';
import { isContentError } from '../../services/content-error.js';
import { PageInputError } from './services/PageInputError.js';
import { PAGE_CONTENT_TYPE_ID } from './services/page-content-type.js';
import { MAX_PROPOSED_BODY_CHARACTERS } from './services/page.service.js';

/** Provider id passed to `registerTool`, so the admin page groups these under this module. */
const PROVIDER_ID = 'pages';

/**
 * Every tool's name, led by the module id. Spelled once here so the `name`
 * fields, the cross-references inside sibling descriptions, and the log
 * context cannot drift apart. Renaming a shipped tool drops its stored
 * enabled state and policy overrides and breaks any saved prompt naming it.
 */
export const AI_TOOL_NAMES = {
    list: 'pages-list',
    search: 'pages-search',
    get: 'pages-get',
    proposeEdit: 'pages-propose-edit',
    proposePage: 'pages-propose-page'
} as const;

/**
 * The classification of `pages-propose-edit` and `pages-propose-page`.
 *
 * External and irreversible because an approved edit or new page changes what
 * every visitor reads, and published text has been seen once it is live.
 * `forcesCuratorReview: true` bound to `core:page` describes what the tools
 * do: every write goes through the core content service as a non-curator, so
 * core holds it in the curation queue. The binding lets the governor check that
 * claim against the live curation registration instead of trusting it.
 *
 * `pages-propose-page` can also place the new page under a root of the page
 * structure, and that placement is stored at once, outside the queue. It is
 * still covered by the claim, because it shows nothing until the page is
 * approved: a trail and a landing page only describe pages visitors can
 * reach. The queue item names the root, so the curator approving the page
 * sees the placement the approval makes visible.
 */
const PAGE_EDIT_CAPABILITY: IAiToolCapability = {
    sideEffect: 'external',
    reversible: false,
    sensitivity: 'public',
    forcesCuratorReview: true,
    curationTypeId: PAGE_CONTENT_TYPE_ID
};

/**
 * Content service refusals that the model caused or can act on, so their
 * message is returned to it as an input error rather than hidden.
 */
const INPUT_CONTENT_ERROR_CODES: ReadonlySet<string> = new Set(['not-found', 'deleted', 'vetoed', 'forbidden']);

/**
 * The classification all three tools declare.
 *
 * Read-only, free, and `public`, because the service returns only what a
 * visitor is served. Not `surfacesUntrustedContent`: every served version
 * was written or approved by a curator, since core holds any other author's
 * change for review before visitors see it.
 */
const PAGE_READ_CAPABILITY: IAiToolCapability = {
    sideEffect: 'read',
    reversible: true,
    sensitivity: 'public'
};

/** Summaries returned per call when the caller does not say, and the most it may ask for. */
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;

/** Longest search text accepted, so the query stays a phrase rather than a pasted document. */
const MAX_QUERY_LENGTH = 100;

/** Most pages one `pages-get` call reads. */
const MAX_GET_PAGES = 5;

/**
 * Longest markdown body returned per page. Five pages at this size is about
 * 100,000 characters, which bounds how much of the model's context one call
 * can spend. It is the same figure as the longest body `pages-propose-edit`
 * may replace, because a model can only safely replace a body it read in full.
 */
const MAX_BODY_CHARACTERS = MAX_PROPOSED_BODY_CHARACTERS;

/** Length of the plain-text opening each summary carries. */
const EXCERPT_CHARACTERS = 240;

/** Longest identifier accepted by `pages-get`, which covers any real URL. */
const MAX_IDENTIFIER_LENGTH = 500;

/** Longest section address `pages-propose-page` accepts, the longest address a root may have. */
const MAX_ROOT_ADDRESS_LENGTH = 120;

/**
 * The one page structure read the tools make: the name and address of each
 * root, to check the section a model names. Declared narrowly so the tools
 * cannot edit the structure.
 */
export type IPageToolStructureAccess = Pick<IPageStructureService, 'listRootSteps'>;

/** Shape of a core content id, which `crypto.randomUUID()` issues. */
const CONTENT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The rule for telling a site page from a blog post, shared by every page
 * tool's description so the model reads the same line whichever tool it is
 * weighing.
 *
 * Pages and the blog both hold written content, and their tools sit side by
 * side in one flat list. Without a stated rule a model picks by the nearest
 * word in the request, and a news item drafted as a page sits at a fixed
 * address going stale. The blog belongs to a plugin that can be disabled, so
 * its tools are referred to generally rather than by name.
 */
const PAGES_VERSUS_BLOG_GUIDANCE =
    'A site page is standing reference content kept current at a fixed address, such as a guide, explainer, policy, or documentation. ' +
    'Dated writing about something that happened, such as news, a market update, or a time-bound analysis, is a blog post, not a page; ' +
    'use the blog tools for those when they are available. ';

/** The sentence every read tool's description ends with, stating what the three tools share. */
const SHARED_DESCRIPTION =
    'Pages are TronRelic\'s admin-written site pages served at paths such as /about. ' +
    PAGES_VERSUS_BLOG_GUIDANCE +
    'These tools return only published pages exactly as visitors see them; drafts and edits waiting for review are never returned. ' +
    'Read-only; never changes a page.';

/** One page as the list and search tools return it. */
interface IPageSummaryView {
    /** Core content id, or null for an older page that can only be read by slug. */
    id: string | null;
    slug: string;
    title: string;
    description: string;
    keywords: string[];
    updatedAt: string;
    excerpt: string;
}

/** A refusal written for the model, carried as a thrown error so validation can stay in small helpers. */
class PageToolInputError extends Error {}

/**
 * Turn a page's markdown into a short plain-text opening.
 *
 * Summaries carry this so the model can pick the right page without spending
 * a `pages-get` call on each candidate. Link and image syntax keeps only its
 * text, and the remaining markdown punctuation is dropped, because the model
 * reads the excerpt as prose.
 *
 * @param markdown - The page body, without frontmatter.
 * @returns At most `EXCERPT_CHARACTERS` characters of plain text, ending in an ellipsis when cut.
 */
function toExcerpt(markdown: string): string {
    const text = markdown
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/[#>*_`~|]/g, '')
        .replace(/\s+/g, ' ')
        .trim();

    return text.length > EXCERPT_CHARACTERS ? `${text.slice(0, EXCERPT_CHARACTERS).trimEnd()}…` : text;
}

/**
 * Reduce a public page to the summary the list and search tools return.
 *
 * @param page - The page from the service.
 * @returns The summary, without the body.
 */
function toSummaryView(page: IPublicPage): IPageSummaryView {
    return {
        id: page.id,
        slug: page.slug,
        title: page.title,
        description: page.description,
        keywords: page.keywords,
        updatedAt: page.updatedAt.toISOString(),
        excerpt: toExcerpt(page.body)
    };
}

/**
 * Reduce a public page to the full view `pages-get` returns, capping the body.
 *
 * @param page - The page from the service.
 * @returns The page with its markdown, `truncated` set when the body was cut,
 *   and the full length so the model knows how much it did not see.
 */
function toFullView(page: IPublicPage): Record<string, unknown> {
    const truncated = page.body.length > MAX_BODY_CHARACTERS;

    return {
        id: page.id,
        slug: page.slug,
        title: page.title,
        description: page.description,
        keywords: page.keywords,
        ...(page.ogImage ? { ogImage: page.ogImage } : {}),
        updatedAt: page.updatedAt.toISOString(),
        markdown: truncated ? page.body.slice(0, MAX_BODY_CHARACTERS) : page.body,
        truncated,
        ...(truncated ? { totalCharacters: page.body.length } : {})
    };
}

/**
 * Read an optional whole-number argument within a range.
 *
 * @param value - The raw argument, possibly absent.
 * @param field - The parameter name, for the message.
 * @param fallback - The value used when the argument is absent.
 * @param max - The largest accepted value.
 * @returns An integer from 1 to `max`.
 */
function readPositiveInteger(value: unknown, field: string, fallback: number, max: number): number {
    let result = fallback;
    if (value !== undefined && value !== null) {
        if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > max) {
            throw new PageToolInputError(`${field} must be a whole number from 1 to ${max}.`);
        }
        result = value;
    }
    return result;
}

/**
 * Read the paging arguments shared by the list and search tools.
 *
 * @param input - The tool input.
 * @returns The 1-based page number, the page size, and the matching skip.
 */
function readPaging(input: Record<string, unknown>): { page: number; limit: number; skip: number } {
    const page = readPositiveInteger(input.page, 'page', 1, Number.MAX_SAFE_INTEGER);
    const limit = readPositiveInteger(input.limit, 'limit', DEFAULT_LIMIT, MAX_LIMIT);

    return { page, limit, skip: (page - 1) * limit };
}

/**
 * Turn one `pages-get` identifier into the form the service accepts: a slug
 * starting with `/`, or a lower-cased content id.
 *
 * A full URL is accepted and reduced to its path, because a model is far more
 * likely to hold a link than an id. A trailing slash, query string, or
 * fragment is removed, since stored slugs carry none of them.
 *
 * @param value - One raw identifier from the model.
 * @returns The normalized slug or content id.
 */
function normalizeIdentifier(value: unknown): string {
    const text = typeof value === 'string' ? value.trim() : '';
    if (text.length === 0 || text.length > MAX_IDENTIFIER_LENGTH) {
        throw new PageToolInputError(`Each entry in pages must be a non-empty string of at most ${MAX_IDENTIFIER_LENGTH} characters.`);
    }

    let result: string;
    if (/^https?:\/\//i.test(text)) {
        let path: string;
        try {
            path = new URL(text).pathname;
        } catch {
            throw new PageToolInputError(`${JSON.stringify(text.slice(0, 80))} is not a valid URL.`);
        }
        result = path;
    } else if (text.startsWith('/')) {
        result = text.split(/[?#]/)[0];
    } else if (CONTENT_ID_PATTERN.test(text)) {
        result = text.toLowerCase();
    } else {
        throw new PageToolInputError(
            `${JSON.stringify(text.slice(0, 80))} is not a page id, slug, or URL. Use the id from ${AI_TOOL_NAMES.list} (a UUID), a slug starting with / such as "/about", or a full https URL.`
        );
    }

    if (result.startsWith('/') && result.length > 1) {
        result = result.replace(/\/+$/, '') || '/';
    }
    return result;
}

/**
 * Check the section a model named for a new page against the roots that
 * exist, before anything is created.
 *
 * The page service leaves a page unplaced when its root address matches no
 * root, which suits a component that ships a default page. A model is
 * different: a misspelled address would silently produce a page in no
 * section, and the model has no tool to place it afterwards. So an address
 * that is not a root is refused here, with the roots that exist listed, and
 * the model can call again.
 *
 * @param structure - Lists the roots of the page structure.
 * @param value - The `root` argument as the model sent it.
 * @returns The matching root's address, or undefined when no section was named.
 * @throws PageToolInputError when the value is not a root's address.
 */
async function readRoot(structure: IPageToolStructureAccess, value: unknown): Promise<string | undefined> {
    let rootUrl: string | undefined;
    if (value !== undefined && value !== null && value !== '') {
        if (typeof value !== 'string' || value.length > MAX_ROOT_ADDRESS_LENGTH) {
            throw new PageToolInputError(`root must be the address of a site section, such as "/articles", at most ${MAX_ROOT_ADDRESS_LENGTH} characters.`);
        }
        const wanted = value.trim();
        const roots = await structure.listRootSteps();
        const match = roots.find((root) => root.url === wanted);
        if (!match) {
            const advice = roots.length > 0
                ? `The sections are: ${roots.map((root) => `${root.url} (${root.label})`).join(', ')}. Use one of those addresses exactly, or leave root out.`
                : 'This site has no sections yet, so leave root out.';
            throw new PageToolInputError(`No site section has the address ${JSON.stringify(wanted)}. ${advice}`);
        }
        rootUrl = match.url;
    }

    return rootUrl;
}

/**
 * Run one tool call, turning an input refusal into an answer the model can act
 * on and any other failure into a generic one that is logged in full.
 *
 * A page write can also be refused by the page service's field and slug rules
 * or by the core content service. Those refusals describe the model's request
 * (a taken slug, an unknown or deleted page, a vetoed change), so their message
 * is returned as an input error. When curation is unavailable nothing was
 * stored, and the model is told so, since retrying later is the right response.
 *
 * @param logger - Where unexpected failures are recorded.
 * @param toolName - The tool's name, for the log line.
 * @param body - The tool's work.
 * @returns `{ success: true, ... }`, or `{ success: false, error, errorKind }`.
 */
async function runPageTool(
    logger: ISystemLogService,
    toolName: string,
    body: () => Promise<Record<string, unknown>>
): Promise<Record<string, unknown>> {
    let response: Record<string, unknown>;
    try {
        response = { success: true, ...(await body()) };
    } catch (error) {
        if (error instanceof PageToolInputError || error instanceof PageInputError) {
            response = { success: false, error: error.message, errorKind: 'input' };
        } else if (isContentError(error) && INPUT_CONTENT_ERROR_CODES.has(error.code)) {
            response = { success: false, error: error.message, errorKind: 'input' };
        } else if (isContentError(error) && error.code === 'curation-unavailable') {
            response = { success: false, error: 'The review queue is unavailable, so the change was not stored. Retrying later may work.', errorKind: 'failed' };
        } else {
            logger.error({ error, tool: toolName }, 'Pages AI tool failed unexpectedly');
            response = { success: false, error: 'The page tool failed. This is not caused by your input; retrying later may work.', errorKind: 'failed' };
        }
    }
    return response;
}

/**
 * Build the five tools against the page service.
 *
 * @param service - The page service the tools go through. Its reads own the
 *   rule that only published, visitor-visible pages are returned, and its
 *   `proposeEdit` and `proposePage` own the field rules and the non-curator
 *   actor that makes core hold every write for review.
 * @param structure - Lists the roots of the page structure, so the new-page
 *   tool can check the section a model names before creating the page.
 * @param logger - Module-scoped logger for unexpected failures.
 * @returns The tools, in the order the admin page lists them.
 */
export function buildPageAiTools(
    service: IPageService,
    structure: IPageToolStructureAccess,
    logger: ISystemLogService
): IAiTool[] {
    /**
     * Run a list or search call through the service and shape the page of
     * results. Shared because the two tools differ only in the search text.
     *
     * @param input - The tool input, for the paging arguments.
     * @param search - The search text, or undefined to list everything.
     * @returns The summaries plus the paging fields both tools return.
     */
    const listSummaries = async (input: Record<string, unknown>, search?: string): Promise<Record<string, unknown>> => {
        const { page, limit, skip } = readPaging(input);
        const result = await service.listPublicPages({ ...(search ? { search } : {}), limit, skip });
        return {
            ...(search ? { query: search } : {}),
            total: result.total,
            page,
            limit,
            hasMore: skip + result.pages.length < result.total,
            pages: result.pages.map(toSummaryView)
        };
    };

    const list: IAiTool = {
        name: AI_TOOL_NAMES.list,
        title: 'List site pages',
        description:
            'List the published site pages, most recently changed first, as short summaries without the body. ' +
            `Use to see which pages exist or to browse them; use ${AI_TOOL_NAMES.search} instead to find pages about a topic. ` +
            `Parameters: page (optional, 1-based, default 1); limit (optional, default ${DEFAULT_LIMIT}, at most ${MAX_LIMIT}). ` +
            'Returns total (every published page), page, limit, hasMore, and pages[] of { id, slug, title, description, keywords, updatedAt, excerpt }, where excerpt is a short plain-text opening of the body. ' +
            `Pass an id or slug to ${AI_TOOL_NAMES.get} to read a page in full. ` +
            SHARED_DESCRIPTION,
        capability: PAGE_READ_CAPABILITY,
        inputSchema: {
            type: 'object',
            description: 'Paging for the published-page list.',
            properties: {
                page: { type: 'integer', minimum: 1, description: '1-based page number. Default 1.' },
                limit: { type: 'integer', minimum: 1, maximum: MAX_LIMIT, description: `Pages per call. Default ${DEFAULT_LIMIT}, at most ${MAX_LIMIT}.` }
            },
            additionalProperties: false
        },
        handler: async (input) => runPageTool(logger, AI_TOOL_NAMES.list, async () => listSummaries(input))
    };

    const search: IAiTool = {
        name: AI_TOOL_NAMES.search,
        title: 'Search site pages',
        description:
            'Search the published site pages for a text, most recently changed first, as short summaries without the body. ' +
            'The query is matched case-insensitively as a literal substring of each page\'s title, slug, description, keywords, and body. It is not a boolean or fuzzy search, so use a distinctive word or short phrase such as "energy rental", not a whole question. ' +
            `Use to find pages about a topic; use ${AI_TOOL_NAMES.list} to browse everything. ` +
            `Parameters: query (required, 1 to ${MAX_QUERY_LENGTH} characters); page (optional, 1-based, default 1); limit (optional, default ${DEFAULT_LIMIT}, at most ${MAX_LIMIT}). ` +
            'Returns query, total (every match), page, limit, hasMore, and pages[] of { id, slug, title, description, keywords, updatedAt, excerpt }. No matches returns an empty list, not an error. ' +
            `Pass an id or slug to ${AI_TOOL_NAMES.get} to read a page in full. ` +
            SHARED_DESCRIPTION,
        capability: PAGE_READ_CAPABILITY,
        inputSchema: {
            type: 'object',
            description: 'Free-text search over published pages.',
            properties: {
                query: { type: 'string', description: `Text to find (1 to ${MAX_QUERY_LENGTH} characters), matched case-insensitively as a literal substring.` },
                page: { type: 'integer', minimum: 1, description: '1-based page number. Default 1.' },
                limit: { type: 'integer', minimum: 1, maximum: MAX_LIMIT, description: `Pages per call. Default ${DEFAULT_LIMIT}, at most ${MAX_LIMIT}.` }
            },
            required: ['query'],
            additionalProperties: false
        },
        inputExamples: [
            { query: 'energy rental' },
            { query: 'staking', limit: 5 }
        ],
        handler: async (input) => runPageTool(logger, AI_TOOL_NAMES.search, async () => {
            const query = typeof input.query === 'string' ? input.query.trim() : '';
            if (query.length === 0 || query.length > MAX_QUERY_LENGTH) {
                throw new PageToolInputError(`query must be text of 1 to ${MAX_QUERY_LENGTH} characters.`);
            }
            return listSummaries(input, query);
        })
    };

    const get: IAiTool = {
        name: AI_TOOL_NAMES.get,
        title: 'Read site pages',
        description:
            'Read one or more published site pages in full, including the markdown body. ' +
            `Use after ${AI_TOOL_NAMES.list} or ${AI_TOOL_NAMES.search} to read the pages you picked, or directly when you already know a page's path or link. ` +
            `Parameters: pages (required, 1 to ${MAX_GET_PAGES} entries). Each entry is a page id from a list or search result (a UUID), a slug starting with / such as "/about", or a full URL to a page on the site, which is reduced to its path. ` +
            'A slug the page used to have still finds it, at its current slug. ' +
            'Returns pages[], one per entry in the order given, of { requested, found, page }. page is { id, slug, title, description, keywords, ogImage, updatedAt, markdown, truncated, totalCharacters } or null when no published page answers to the entry; null is a normal result, not an error. ' +
            `markdown is the body without its frontmatter, cut to ${MAX_BODY_CHARACTERS} characters, with truncated true and totalCharacters set when it was cut. ` +
            SHARED_DESCRIPTION,
        capability: PAGE_READ_CAPABILITY,
        inputSchema: {
            type: 'object',
            description: 'The pages to read.',
            properties: {
                pages: {
                    type: 'array',
                    items: { type: 'string', description: 'A page id (UUID), a slug starting with /, or a full URL to the page.' },
                    minItems: 1,
                    maxItems: MAX_GET_PAGES,
                    description: `1 to ${MAX_GET_PAGES} pages to read, by id, slug, or URL.`
                }
            },
            required: ['pages'],
            additionalProperties: false
        },
        inputExamples: [
            { pages: ['/about'] },
            { pages: ['3f2b8c1e-9d4a-4e7b-8a1c-5d6e7f809a1b', '/guides/energy-rental'] }
        ],
        handler: async (input) => runPageTool(logger, AI_TOOL_NAMES.get, async () => {
            if (!Array.isArray(input.pages) || input.pages.length === 0 || input.pages.length > MAX_GET_PAGES) {
                throw new PageToolInputError(`pages must be a list of 1 to ${MAX_GET_PAGES} page ids, slugs, or URLs.`);
            }
            const requested = input.pages.map((value) => (typeof value === 'string' ? value.trim() : ''));
            const identifiers = input.pages.map(normalizeIdentifier);
            const found = await service.getPublicPages(identifiers);
            return {
                pages: found.map((page, index) => ({
                    requested: requested[index],
                    found: page !== null,
                    page: page ? toFullView(page) : null
                }))
            };
        })
    };

    const proposeEdit: IAiTool = {
        name: AI_TOOL_NAMES.proposeEdit,
        title: 'Propose a page edit',
        description:
            'Propose an edit to an existing site page for human review. The edit is NOT applied to the live page immediately: it is held in the central curation queue, ' +
            'and visitors keep seeing the current published version until an admin approves the edit. ' +
            `Use when asked to correct, update, or improve a page that already exists. This tool cannot create pages (use ${AI_TOOL_NAMES.proposePage}), delete them, publish or unpublish them, or change their address. ` +
            PAGES_VERSUS_BLOG_GUIDANCE +
            `BEFORE editing, find the page with ${AI_TOOL_NAMES.search} or ${AI_TOOL_NAMES.list} and read it in full with ${AI_TOOL_NAMES.get}, so the edit is based on what the page actually says. ` +
            'Send only the fields you are changing; an absent field keeps its current value. ' +
            `Parameters: pageId (required) is the page id (a UUID) those tools return. ` +
            'title (optional, plain text, at most 200 characters) replaces the page title; the page keeps its address. ' +
            `body (optional, markdown, at most ${MAX_PROPOSED_BODY_CHARACTERS} characters) replaces the WHOLE body, so send the complete corrected markdown that ${AI_TOOL_NAMES.get} returned with your changes applied, never just the changed passage, and never a frontmatter block. ` +
            'A body edit is refused for a page whose body was cut short by the read tool or holds hidden HTML comments or scripts, because replacing it would delete text you never saw; ask an admin instead. ' +
            'description (optional, at most 500 characters) replaces the search-result summary; keep it accurate to the page. An empty string clears it. ' +
            'keywords (optional, up to 20 short strings) replaces the whole keyword list. ' +
            'ogImage (optional) replaces the social image and must be a path on this site starting with / or an https URL. An empty string clears it. ' +
            'If the page already has an edit waiting for review, your change is applied on top of that pending edit and joins the same review. ' +
            'Returns { success, pageId, slug, pendingReview }. pendingReview is false only when the page did not change at all. ' +
            'Never use this to answer the user or relay findings; write those as normal text in the conversation.',
        capability: PAGE_EDIT_CAPABILITY,
        inputSchema: {
            type: 'object',
            description: 'The page to edit and the fields to change, held for curator review.',
            properties: {
                pageId: { type: 'string', description: `The id (a UUID) of the page to edit, as returned by ${AI_TOOL_NAMES.list}, ${AI_TOOL_NAMES.search}, or ${AI_TOOL_NAMES.get}.` },
                title: { type: 'string', description: 'Replacement title, at most 200 characters. The page keeps its address.' },
                body: { type: 'string', description: `Replacement markdown body without frontmatter, at most ${MAX_PROPOSED_BODY_CHARACTERS} characters. Replaces the whole body.` },
                description: { type: 'string', description: 'Replacement search-result summary, at most 500 characters. An empty string clears it.' },
                keywords: {
                    type: 'array',
                    items: { type: 'string', description: 'One keyword, at most 64 characters.' },
                    maxItems: 20,
                    description: 'Replacement keyword list, up to 20 entries. Replaces the whole list.'
                },
                ogImage: { type: 'string', description: 'Replacement social image: a path on this site starting with /, or an https URL. An empty string clears it.' }
            },
            required: ['pageId'],
            additionalProperties: false
        },
        // A metadata-only correction, a retitle with keywords, and a full-body
        // replacement. Each sends only the fields it changes, which is the
        // habit the description asks for.
        inputExamples: [
            { pageId: '3f2b8c1e-9d4a-4e7b-8a1c-5d6e7f809a1b', description: 'How energy rental works on TRON, and when renting beats staking TRX.' },
            { pageId: '3f2b8c1e-9d4a-4e7b-8a1c-5d6e7f809a1b', title: 'Renting Energy on TRON', keywords: ['energy', 'rental', 'tron'] },
            { pageId: '3f2b8c1e-9d4a-4e7b-8a1c-5d6e7f809a1b', body: '# Renting Energy on TRON\n\nRenting energy avoids the upfront cost of staking TRX...\n\n## When to rent\n\nRent when...' }
        ],
        handler: async (input) => runPageTool(logger, AI_TOOL_NAMES.proposeEdit, async () => {
            const pageId = typeof input.pageId === 'string' ? input.pageId.trim() : '';
            if (!CONTENT_ID_PATTERN.test(pageId)) {
                throw new PageToolInputError(`pageId must be a page id (a UUID) as returned by ${AI_TOOL_NAMES.list}.`);
            }
            // Field rules belong to the service; the raw values are forwarded.
            const outcome = await service.proposeEdit(pageId.toLowerCase(), {
                title: input.title as string | undefined,
                body: input.body as string | undefined,
                description: input.description as string | undefined,
                keywords: input.keywords as string[] | undefined,
                ogImage: input.ogImage as string | undefined,
                source: `ai-tool:${AI_TOOL_NAMES.proposeEdit}`
            });
            return { pageId: outcome.pageId, slug: outcome.slug, pendingReview: outcome.pendingReview };
        })
    };

    const proposePage: IAiTool = {
        name: AI_TOOL_NAMES.proposePage,
        title: 'Propose a new page',
        description:
            'Propose a NEW site page for human review. The page is NOT published immediately: it is held in the central curation queue, ' +
            'and nothing is served at its address until an admin approves it. Approving it publishes it. ' +
            'Pages are TronRelic\'s site pages served at a path such as /developers/mcp. ' +
            PAGES_VERSUS_BLOG_GUIDANCE +
            `Use when asked to create a page that does not exist yet. To change an existing page, use ${AI_TOOL_NAMES.proposeEdit} instead. ` +
            `BEFORE drafting, call ${AI_TOOL_NAMES.search} for the main subject. If a page already covers it, propose an edit to that page or tell the user, instead of creating a near-duplicate. ` +
            'Write for a reader: plain language, clear headings, and facts that match what the site actually offers. ' +
            'Write every link to another page on this site as a root-relative path such as /resource-markets, and every link off the site as a full https:// URL. ' +
            'Parameters: title (required, plain text, at most 200 characters) is the page heading and search-result title. ' +
            'slug (optional) is the address, such as "/developers/mcp": lowercase a-z, 0-9, and hyphens, with / between parts, at most 120 characters. It is normalized the way the admin editor normalizes it, and when absent it is made from the title. ' +
            'It must not be taken by another page or by an old address a page redirects from, and must not shadow a reserved route such as /api, /system, or /blog. ' +
            `body (required, markdown, at most ${MAX_PROPOSED_BODY_CHARACTERS} characters) is the page content, without a frontmatter block; GitHub Flavored Markdown is supported. ` +
            'description (required, at most 500 characters, aim for about 150) is the one-sentence summary shown under the title in a search result; state what the page says rather than repeating the title. ' +
            'keywords (optional, up to 20 short strings). ' +
            'ogImage (optional) is the social image and must be a path on this site starting with / or an https URL. ' +
            'root (optional) is the address of the site section to place the page under, such as "/articles". A section is separate from the slug: a page at any address can sit under any section. ' +
            'Once the page is approved, it shows the section in its breadcrumb trail and is listed on the section\'s landing page when the section has one. ' +
            'Set root only when the request names a section or says the page belongs in one; otherwise leave it out, and an admin can place the page later. ' +
            'An address that is not a section comes back as an input error listing the sections that exist; nothing is created, so call again with one of those or without root. ' +
            'Returns { success, pageId, slug, pendingReview, placedUnder }, where slug is the normalized address the page will be served at once approved, ' +
            'and placedUnder is { label, url } of the section the page was placed under, or null when it was placed under none. Never report the slug as live. ' +
            'A taken or reserved slug comes back as an input error naming the conflict; choose another slug and call again. ' +
            'Never use this to answer the user or relay findings; write those as normal text in the conversation.',
        capability: PAGE_EDIT_CAPABILITY,
        inputSchema: {
            type: 'object',
            description: 'The new page to hold for curator review.',
            properties: {
                title: { type: 'string', description: 'Page title, at most 200 characters.' },
                slug: { type: 'string', description: 'Address such as "/developers/mcp", at most 120 characters. Absent derives it from the title.' },
                body: { type: 'string', description: `Markdown body without frontmatter, at most ${MAX_PROPOSED_BODY_CHARACTERS} characters.` },
                description: { type: 'string', description: 'Search-result summary, 1 to 500 characters.' },
                keywords: {
                    type: 'array',
                    items: { type: 'string', description: 'One keyword, at most 64 characters.' },
                    maxItems: 20,
                    description: 'Keyword list, up to 20 entries.'
                },
                ogImage: { type: 'string', description: 'Social image: a path on this site starting with /, or an https URL.' },
                root: { type: 'string', description: 'Address of the site section to place the page under, such as "/articles". Absent places it under none.' }
            },
            required: ['title', 'body', 'description'],
            additionalProperties: false
        },
        // The smallest valid call, which lets the slug come from the title, a
        // fuller one choosing its own nested address and keywords, and one
        // placed under a section whose address differs from the page's own.
        inputExamples: [
            {
                title: 'Energy Rental Glossary',
                description: 'Plain definitions of the terms used on TronRelic\'s energy rental pages, from bandwidth to delegation.',
                body: '## Energy\n\nEnergy pays for smart contract calls on TRON...\n\n## Bandwidth\n\nBandwidth pays for the bytes a transaction takes...'
            },
            {
                title: 'Connect an AI Assistant to TronRelic',
                slug: '/developers/mcp',
                description: 'How to connect Claude, ChatGPT, Cursor, or VS Code to TronRelic\'s public MCP server, and the limits that apply.',
                body: '## Server address\n\nhttps://tronrelic.com/mcp/public\n\n## Claude\n\nAdd it as a custom connector...',
                keywords: ['mcp', 'ai', 'claude', 'tron energy']
            },
            {
                title: 'How TRON Energy Rental Works',
                slug: '/p/energy-rental-explained',
                root: '/articles',
                description: 'What renting energy on TRON means, who delivers it, and how the price compares with burning TRX for a transfer.',
                body: '## What energy is\n\nEvery smart contract call on TRON uses energy...\n\n## Renting it\n\nA rental market delegates energy to your wallet for a set time...'
            }
        ],
        handler: async (input) => runPageTool(logger, AI_TOOL_NAMES.proposePage, async () => {
            // The section is checked first, so a wrong one refuses the call
            // before a page exists. Field and slug rules belong to the
            // service; those raw values are forwarded.
            const rootUrl = await readRoot(structure, input.root);
            const outcome = await service.proposePage({
                title: input.title as string,
                slug: input.slug as string | undefined,
                body: input.body as string,
                description: input.description as string,
                keywords: input.keywords as string[] | undefined,
                ogImage: input.ogImage as string | undefined,
                ...(rootUrl ? { rootUrl } : {}),
                source: `ai-tool:${AI_TOOL_NAMES.proposePage}`
            });
            return {
                pageId: outcome.pageId,
                slug: outcome.slug,
                pendingReview: outcome.pendingReview,
                placedUnder: outcome.placedUnder ?? null
            };
        })
    };

    return [list, search, get, proposeEdit, proposePage];
}

/**
 * Register the page tools whenever the core `'ai-tools'` registry is available.
 *
 * The AI tools module publishes the registry in its own `run()` phase, which
 * comes after this module's, so the tools subscribe to its presence with
 * `watch()` rather than looking it up once. Each tool is unregistered before it
 * is registered, so the registry coming back does not trip the duplicate-name
 * guard. A failure is logged rather than thrown, because AI tooling is optional
 * and must not stop pages from being served.
 *
 * @param serviceRegistry - The registry to watch for `'ai-tools'`.
 * @param service - The page service the tools read and propose edits through.
 * @param structure - The page structure the new-page tool checks a named
 *   section against.
 * @param logger - Module-scoped logger.
 * @returns Disposer that removes the watch subscription.
 */
export function registerPageAiTools(
    serviceRegistry: IServiceRegistry,
    service: IPageService,
    structure: IPageToolStructureAccess,
    logger: ISystemLogService
): ServiceWatchDisposer {
    const tools = buildPageAiTools(service, structure, logger);

    return serviceRegistry.watch<IAiToolRegistry>('ai-tools', {
        onAvailable: (registry) => {
            for (const tool of tools) {
                try {
                    registry.unregisterTool(tool.name);
                    registry.registerTool(tool, PROVIDER_ID);
                } catch (error) {
                    logger.error({ error, tool: tool.name }, 'Failed to register a pages AI tool');
                }
            }
            logger.info({ tools: tools.map(tool => tool.name) }, 'Registered pages AI tools');
        }
    });
}
