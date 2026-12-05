/**
 * @fileoverview Auto-generated category landing page for menu container nodes.
 *
 * Server component that renders a card grid of child menu items with icon,
 * title, and description. Receives SSR-fetched data as props from the
 * catch-all route so the page renders immediately without loading spinners.
 * Used by every container node in the menu system unless a plugin or custom
 * page claims the URL.
 *
 * When children name a `section`, the cards are grouped under one `<h2>` per
 * section, and an "On this page" row of links jumps to each, so a long page
 * of cards can be scanned and skipped through on a phone. The links wrap
 * rather than scroll sideways, so none are hidden off-screen, and the row is
 * not sticky, so it never covers content or breaks under zoom.
 *
 * Labels, descriptions, and headings are operator-written English, so every
 * one renders through the translator the route hands in. The label keys are
 * the ones the navigation uses (see `menuTranslationKey`), so translating a
 * menu item once covers both its link in the menu and its card here.
 */

import { ArrowDown } from 'lucide-react';
import type { ITranslator } from '@/types';
import { Page, PageHeader, Grid, Section, Stack } from '../../../../components/layout';
import { LinkCard } from '../../../../components/ui/LinkCard';
import { menuTranslationKey, menuSectionTranslationKey } from '../../lib/menuTranslationKey';
import { groupLandingSections } from '../../lib/groupLandingSections';
import type { ILandingSection } from '../../types/ILandingSection';
import { resolveIcon } from './iconResolver';
import styles from './CategoryLandingPage.module.scss';

/**
 * Serializable menu node data passed from the server component.
 */
interface ICategoryNode {
    label: string;
    description?: string;
    /** The container's own URL, which identifies its translation keys. */
    url: string;
}

/**
 * Serializable child menu item data passed from the server component.
 */
interface ICategoryChild {
    _id?: string;
    label: string;
    description?: string;
    /** Heading the card is grouped under; see `IMenuNode.section`. */
    section?: string;
    url: string;
    icon?: string;
}

/**
 * Props for CategoryLandingPage.
 */
interface ICategoryLandingPageProps {
    /** The parent container node with label and description. */
    node: ICategoryNode;
    /** Direct children of the container, sorted by order. */
    items: ICategoryChild[];
    /** Menu namespace the container belongs to, which scopes its translation keys. */
    namespace: string;
    /**
     * Translator for the page's language. Passed in because this is a server
     * component and cannot call `useTranslation`; the route builds it with
     * `getServerTranslator`.
     */
    t: ITranslator['t'];
    /**
     * Rewrites a stored, unprefixed link for the page's language, so a card
     * on a translated page leads to the translated page where one exists.
     * Passed in for the same reason as `t`; the route builds it with
     * `localizeHref` from the request's localization seed.
     */
    localizeHref: (href: string) => string;
}

/** Id of the visible "On this page" label, which names the jump-link landmark. */
const JUMP_LABEL_ID = 'category-landing-jump-label';

/**
 * Auto-generated category landing page component.
 *
 * Displays the container's children as linked cards, each the shared
 * `LinkCard` with the item's lucide-react icon, title, and description.
 * Children are grouped into headed sections when any of them names one, and
 * the page lists a jump link per section when there are two or more.
 * Follows the SSR + Live Updates pattern: data arrives as props from the
 * server component in the catch-all route.
 *
 * @param props.node - Parent container node providing page title and subtitle
 * @param props.items - Child menu items to render as linked cards
 * @param props.namespace - Menu namespace used to build each item's translation keys
 * @param props.t - Translator for the page's language
 * @param props.localizeHref - Link rewriter for the page's language
 */
export function CategoryLandingPage({ node, items, namespace, t, localizeHref }: ICategoryLandingPageProps) {
    const sections = groupLandingSections(items);
    const hasHeadings = sections.some(section => section.heading !== undefined);
    const showJumpLinks = hasHeadings && sections.length >= 2;

    /**
     * Translate a section's heading, or title the group of children that
     * named no section "Other".
     *
     * @param section - The section whose heading is being drawn.
     * @returns The heading in the page's language.
     */
    const headingFor = (section: ILandingSection<ICategoryChild>): string => {
        const text = section.heading === undefined
            ? t('menu.landing.otherSection', 'Other')
            : t(menuSectionTranslationKey(namespace, node, section.heading), section.heading);

        return text;
    };

    /**
     * Draw one section's cards as a responsive grid.
     *
     * @param sectionItems - The children in the section, in menu order.
     * @returns The grid of linked cards.
     */
    const renderGrid = (sectionItems: ICategoryChild[]) => (
        <Grid columns="responsive" gap="md">
            {sectionItems.map(item => {
                const IconComponent = item.icon ? resolveIcon(item.icon) : undefined;

                return (
                    <LinkCard
                        key={item.url}
                        href={localizeHref(item.url)}
                        title={t(menuTranslationKey(namespace, item), item.label)}
                        description={item.description
                            ? t(menuTranslationKey(namespace, item, 'description'), item.description)
                            : undefined}
                        icon={IconComponent ? <IconComponent size={24} /> : undefined}
                    />
                );
            })}
        </Grid>
    );

    return (
        <Page>
            <PageHeader
                title={t(menuTranslationKey(namespace, node), node.label)}
                subtitle={node.description
                    ? t(menuTranslationKey(namespace, node, 'description'), node.description)
                    : undefined}
            />
            {showJumpLinks && (
                <nav aria-labelledby={JUMP_LABEL_ID} className={styles.jump_nav}>
                    <p id={JUMP_LABEL_ID} className={styles.jump_label}>
                        {t('menu.landing.onThisPage', 'On this page')}
                    </p>
                    <ul className={styles.jump_list}>
                        {sections.map(section => (
                            <li key={section.id}>
                                <a href={`#${section.id}`} className={`chip ${styles.jump_link}`}>
                                    <ArrowDown size={14} aria-hidden="true" />
                                    {headingFor(section)}
                                </a>
                            </li>
                        ))}
                    </ul>
                </nav>
            )}
            <div className={styles.sections}>
                {hasHeadings ? (
                    <Stack gap="lg">
                        {sections.map(section => (
                            <Section key={section.id} gap="sm" aria-labelledby={section.id}>
                                <h2 id={section.id} className={styles.section_heading}>
                                    {headingFor(section)}
                                </h2>
                                {renderGrid(section.items)}
                            </Section>
                        ))}
                    </Stack>
                ) : renderGrid(items)}
            </div>
        </Page>
    );
}
