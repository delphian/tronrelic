import { randomUUID } from 'node:crypto';
import type { IMigration, IMigrationContext } from '@/types';

/**
 * Seed the page structure with the two sections the site already has.
 *
 * **Why this migration exists:**
 * A CMS page's breadcrumb trail used to be worked out from its address: a
 * page at `/tools/whales` got a Tools step because `/tools` is a menu
 * category. The trail now comes from the page structure, which places pages
 * under roots by content id, so the address no longer matters. With an empty
 * structure every page would lose its section step. This migration writes the
 * structure that reproduces what visitors and search engines see today, so
 * nothing changes for the tool pages, and it turns the hand-made Articles
 * menu into a root so those pages keep their place too.
 *
 * **Changes being made:**
 * Inserts up to two documents into `module_pages_structure_roots`:
 * - **Tools** at `/tools`, holding every page whose address starts with
 *   `/tools/`. The tools module keeps serving `/tools` and its menu, so the
 *   root does not serve a landing page; it only supplies the breadcrumb step.
 *   It is created even when no such page exists yet, because the tools
 *   module's Bootstrap tab proposes each tool page under `/tools` and a
 *   proposal naming an address no root holds is left unplaced.
 * - **Articles** at `/articles`, holding the pages the entries under the
 *   Articles menu container link to, in menu order. A page is matched by its
 *   current address or one it redirects from, so an entry such as
 *   `/tron-permission-id-lending-pool-signals` is included although its
 *   address is outside `/articles/`. This root serves its own landing page.
 *
 * **What changes for visitors:**
 * `/articles` is served by the pages module from then on, with one card per
 * page built from the page's own title and description, instead of the menu
 * category page built from the menu entries' labels. The menu entries are
 * not touched, so the navigation keeps listing them.
 *
 * **Atomicity:**
 * Everything is read and decided before the first write, and each root is one
 * `insertOne`. Production runs a standalone MongoDB with no transaction, so
 * the migration is written to be safe to run again: a root whose address
 * already exists is left exactly as it is, and a page already placed under
 * any root is not placed a second time.
 *
 * **Rollback:**
 * ```javascript
 * db.module_pages_structure_roots.deleteMany({ url: { $in: ['/tools', '/articles'] } });
 * ```
 */

/** Collection the page structure service reads; repeated here because a migration must not import module code that can change after it has run. */
const STRUCTURE_COLLECTION = 'module_pages_structure_roots';

/** Address of the Tools section, served by the tools module's menu category. */
const TOOLS_URL = '/tools';

/** Address of the Articles section, served until now by a hand-made menu category. */
const ARTICLES_URL = '/articles';

/** Shown on the Articles landing page when the menu container had no description of its own. */
const ARTICLES_DEFAULT_DESCRIPTION = 'Guides and explainers about the TRON network: energy and fees, staking, wallets, and account security.';

/** The page fields this migration reads. */
interface IPageRow {
    contentId?: string;
    slug: string;
    oldSlugs?: string[];
    deletedAt?: Date | null;
    approved?: { slug?: string; oldSlugs?: string[] } | null;
}

/** The menu node fields this migration reads. */
interface IMenuNodeRow {
    _id: { toString(): string };
    namespace: string;
    label: string;
    description?: string;
    url?: string;
    order?: number;
    parent: { toString(): string } | null;
}

/** The root fields this migration reads and writes. */
interface IRootRow {
    rootId: string;
    label: string;
    url: string;
    description: string;
    servesLandingPage: boolean;
    order: number;
    pageIds: string[];
    createdAt: Date;
    updatedAt: Date;
}

/**
 * Every address a page answers at: its latest edit's slug and redirects, and
 * those of the version visitors are served.
 *
 * @param page - A page document.
 * @returns The addresses, with repeats.
 */
function addressesOf(page: IPageRow): string[] {
    return [page.slug, page.approved?.slug, ...(page.oldSlugs ?? []), ...(page.approved?.oldSlugs ?? [])]
        .filter((address): address is string => typeof address === 'string' && address.length > 0);
}

/**
 * The address visitors reach a page at: the approved version's when there is
 * one, otherwise the latest edit's.
 *
 * @param page - A page document.
 * @returns The served address.
 */
function servedSlugOf(page: IPageRow): string {
    return page.approved?.slug ?? page.slug;
}

export const migration: IMigration = {
    id: '012_seed_page_structure',
    description: 'Seed the page structure so breadcrumb trails no longer depend on page addresses: a Tools root holding every page under /tools/, and an Articles root holding the pages the Articles menu entries link to. /articles is then served by the pages module with cards built from each page. Inserts at most two documents; existing roots and menu entries are left as they are. Safe to re-run.',
    dependencies: [],

    async up(context: IMigrationContext): Promise<void> {
        const rootsCollection = context.database.getCollection(STRUCTURE_COLLECTION);
        const existingRoots = (await rootsCollection.find({}).toArray()) as unknown as IRootRow[];
        const pages = ((await context.database.getCollection('pages').find({}).toArray()) as unknown as IPageRow[])
            .filter((page) => page.contentId && !page.deletedAt);
        const menuNodes = (await context.database.getCollection('menu_nodes').find({ namespace: 'main' }).toArray()) as unknown as IMenuNodeRow[];

        const placed = new Set<string>(existingRoots.flatMap((root) => root.pageIds ?? []));
        const now = new Date();
        const inserts: IRootRow[] = [];

        /**
         * Queue a root for insertion unless one already exists at its
         * address, or it would hold no page and nothing later needs the
         * address to resolve.
         *
         * @param label - The root's name.
         * @param url - The root's address.
         * @param description - The landing page text; empty for a root that serves none.
         * @param servesLandingPage - Whether the pages module serves the landing page.
         * @param order - Sort position among the roots.
         * @param candidates - Content ids to place, in order; ids already placed are dropped.
         * @param seedWhenEmpty - Create the root even with no page to put in
         *   it. Set for a root that later page proposals name by address, because
         *   `placeUnderRoot` leaves a page unplaced when no root holds the
         *   address and nothing creates the root afterwards.
         */
        const queueRoot = (
            label: string,
            url: string,
            description: string,
            servesLandingPage: boolean,
            order: number,
            candidates: string[],
            seedWhenEmpty = false
        ): void => {
            const pageIds = Array.from(new Set(candidates)).filter((pageId) => !placed.has(pageId));
            if (existingRoots.some((root) => root.url === url)) {
                console.log(`[Migration] A page structure root already exists at ${url}; left as it is`);
            } else if (pageIds.length === 0 && !seedWhenEmpty) {
                console.log(`[Migration] No unplaced page belongs under ${url}; no root created`);
            } else {
                pageIds.forEach((pageId) => placed.add(pageId));
                inserts.push({ rootId: randomUUID(), label, url, description, servesLandingPage, order, pageIds, createdAt: now, updatedAt: now });
            }

            return;
        };

        // Tools: the rule being replaced gave a Tools step to every page
        // under /tools/, so those are the pages placed here. The root is
        // created even when there is no such page yet, because the tools
        // module's Bootstrap tab proposes every tool page under /tools and a
        // proposal naming an address no root holds is left unplaced.
        const toolPages = pages
            .filter((page) => servedSlugOf(page).startsWith(`${TOOLS_URL}/`))
            .sort((a, b) => servedSlugOf(a).localeCompare(servedSlugOf(b)));
        queueRoot('Tools', TOOLS_URL, '', false, 10, toolPages.map((page) => page.contentId as string), true);

        // Articles: the pages the hand-made menu entries link to, in menu order.
        const articlesContainer = menuNodes.find((node) => node.url === ARTICLES_URL);
        const articleEntries = articlesContainer
            ? menuNodes
                .filter((node) => node.parent !== null && node.parent.toString() === articlesContainer._id.toString())
                .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.label.localeCompare(b.label))
            : [];
        const articleIds: string[] = [];
        for (const entry of articleEntries) {
            const page = entry.url ? pages.find((candidate) => addressesOf(candidate).includes(entry.url as string)) : undefined;
            if (page) {
                articleIds.push(page.contentId as string);
            } else {
                console.log(`[Migration] Articles menu entry "${entry.label}" (${entry.url ?? 'no address'}) matches no page; not placed`);
            }
        }
        queueRoot(
            articlesContainer?.label ?? 'Articles',
            ARTICLES_URL,
            articlesContainer?.description?.trim() || ARTICLES_DEFAULT_DESCRIPTION,
            true,
            20,
            articleIds
        );

        for (const root of inserts) {
            await rootsCollection.insertOne(root);
            console.log(`[Migration] Created page structure root "${root.label}" at ${root.url} with ${root.pageIds.length} page(s)`);
        }
    }
};
