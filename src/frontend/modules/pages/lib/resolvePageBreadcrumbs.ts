/**
 * @fileoverview Builds the breadcrumb trail of a CMS page, ready to render.
 *
 * The trail runs from the home page, through the steps the backend's page
 * structure gives the page, to the page itself. The structure places a page
 * under a root by the page's content id, so the trail does not depend on the
 * page's address: `/p/tronlink-energy` can sit under Articles, and a page
 * moved to a new slug keeps its trail.
 *
 * This function does not decide where a page sits. It takes the steps the
 * backend sent, translates their names, and builds their links in the page's
 * language. A root is named with the same translation key the menu uses for
 * that address, so one translation covers the menu link, the landing page
 * heading, and the breadcrumb step. A link points at the translated address
 * only where that address is published.
 *
 * Server-only: exposed through `modules/pages/server`.
 */

import type { IPageTrailStep } from '@/types';
import { localizeHref, localizePath } from '@/types';
import { absoluteUrl } from '../../../lib/seo';
// Imported from its own file rather than the `menu/server` barrel, which
// also re-exports `CategoryLandingPage` and through it the whole
// lucide-react library.
import { CATEGORY_MENU_NAMESPACE } from '../../menu/lib/CATEGORY_MENU_NAMESPACE';
import { menuTranslationKey } from '../../menu/lib/menuTranslationKey';
import { fetchLocalizationSeed } from '../../localization/server';
import { createTranslator } from '../../localization/lib/createTranslator';
import { CORE_TRANSLATION_NAMESPACE } from '../../localization/lib/CORE_TRANSLATION_NAMESPACE';
import type { ILocalizationSeed } from '../../localization/types';
import type { IPageBreadcrumb } from '../types/IPageBreadcrumb';

/** The page fields a trail needs: its address and its name. */
export interface IBreadcrumbPage {
    /** The page's current, unprefixed slug, such as `/tools/whales`. */
    slug: string;
    /** The page title, used as the last step's name. */
    title: string;
}

/**
 * The lookup the trail depends on, passed in so tests can supply it without a
 * backend.
 */
export interface IPageBreadcrumbDependencies {
    /** Reads the localization snapshot and catalog for a language. */
    fetchSeed: (language: string) => Promise<ILocalizationSeed>;
}

/** The lookup used outside tests. */
const DEFAULT_DEPENDENCIES: IPageBreadcrumbDependencies = {
    fetchSeed: fetchLocalizationSeed
};

/**
 * Build the breadcrumb trail of a page in the language being rendered.
 *
 * @param page - The page being rendered, or null when its metadata could not
 *   be read, which yields an empty trail so the page renders without one.
 * @param steps - The steps between the home page and the page, as the page
 *   metadata endpoint sent them; empty for a page placed under no root.
 * @param language - The language being rendered, so names are translated and
 *   links point at that language's addresses where they exist.
 * @param siteUrl - The site's absolute base URL, since structured data needs absolute links.
 * @param dependencies - The localization lookup; tests replace it.
 * @returns The trail from the home page to the page, or an empty list.
 */
export async function resolvePageBreadcrumbs(
    page: IBreadcrumbPage | null,
    steps: IPageTrailStep[],
    language: string,
    siteUrl: string,
    dependencies: IPageBreadcrumbDependencies = DEFAULT_DEPENDENCIES
): Promise<IPageBreadcrumb[]> {
    let trail: IPageBreadcrumb[] = [];
    if (page) {
        const seed = await dependencies.fetchSeed(language);
        const { t } = createTranslator(seed, CORE_TRANSLATION_NAMESPACE);

        /**
         * Build one step from its name and its root-relative link.
         *
         * @param name - The step's name in the page's language.
         * @param href - The step's link, already in the page's language.
         */
        const toStep = (name: string, href: string): IPageBreadcrumb => ({ name, href, url: absoluteUrl(siteUrl, href) });

        /**
         * Point a site path at the trail's language, falling back to the
         * English address where the path is not published in it.
         *
         * @param path - An unprefixed site path, such as `/tools`.
         */
        const linkTo = (path: string): string => localizeHref(path, language, seed.config);

        trail = [
            toStep(t('breadcrumbs.home', 'Home'), linkTo('/')),
            ...steps.map((step) => toStep(
                t(menuTranslationKey(CATEGORY_MENU_NAMESPACE, { url: step.url, label: step.label }), step.label),
                linkTo(step.url)
            )),
            // The page is being served in this language, so its own address
            // always carries the prefix.
            toStep(page.title, localizePath(page.slug, language))
        ];
    }

    return trail;
}
