/**
 * @fileoverview Breadcrumbs: the visible trail from the home page to the
 * page being read.
 *
 * A page that tells search engines its trail in structured data should show
 * visitors the same trail, and a page reached from a search result needs a
 * way back to the section it belongs to. This component draws the trail it
 * is given and decides nothing about it: the caller works out the steps,
 * translates their names, and builds their links.
 *
 * It uses no hooks, so a server component can render it.
 */

import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { cn } from '../../../lib/cn';
import styles from './Breadcrumbs.module.scss';

/** One step of the trail as it is drawn. */
export interface IBreadcrumbLink {
    /** The step's name, already in the page's language. */
    name: string;
    /** The step's root-relative link, already carrying the language prefix where one applies. */
    href: string;
}

/** Props for {@link Breadcrumbs}. */
export interface IBreadcrumbsProps {
    /** The trail in order, home page first. The last step is the current page and is not a link. */
    items: IBreadcrumbLink[];
    /** Accessible name of the navigation landmark, such as "Breadcrumb", in the page's language. */
    label: string;
    /** Extra class for the landmark, for a caller that needs to place it. */
    className?: string;
}

/**
 * Draw a breadcrumb trail as a navigation landmark holding an ordered list.
 *
 * Every step but the last is a link. The last is marked `aria-current="page"`
 * so a screen reader announces it as where the visitor is, and it is plain
 * text because a link to the page already open does nothing.
 *
 * @param props - The steps, the landmark's accessible name, and an optional class.
 * @returns The trail.
 */
export function Breadcrumbs({ items, label, className }: IBreadcrumbsProps) {
    const lastIndex = items.length - 1;

    return (
        <nav aria-label={label} className={cn(styles.breadcrumbs, className)}>
            <ol className={styles.list}>
                {items.map((item, index) => (
                    <li key={`${index}:${item.href}`} className={styles.item}>
                        {index > 0 && <ChevronRight size={14} aria-hidden="true" className={styles.separator} />}
                        {index === lastIndex
                            ? <span aria-current="page" className={styles.current}>{item.name}</span>
                            : <Link href={item.href} className={styles.link}>{item.name}</Link>}
                    </li>
                ))}
            </ol>
        </nav>
    );
}
