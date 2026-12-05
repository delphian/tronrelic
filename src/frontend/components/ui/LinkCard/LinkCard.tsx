/**
 * @fileoverview LinkCard: a card that is one link to another page.
 *
 * Section landing pages list their pages as a grid of cards, each showing a
 * title and a line about the page. The menu's category landing page and the
 * page structure's landing page both draw that card, so it lives here once
 * instead of being styled separately in each.
 *
 * It uses no hooks, so a server component can render it.
 *
 * When the list it sits in is phone-width, the icon moves beside the heading
 * and the padding steps down, so a landing page with many cards takes less
 * scrolling. The card queries its nearest size container rather than its own
 * width, because a desktop grid column can be narrower than a phone screen
 * and the cards there should keep their full layout.
 */

import type { ReactNode } from 'react';
import Link from 'next/link';
import styles from './LinkCard.module.scss';

/** Props for {@link LinkCard}. */
export interface ILinkCardProps {
    /** Where the card leads, already carrying the language prefix where one applies. */
    href: string;
    /** The card's heading, already in the page's language. */
    title: string;
    /** One or two sentences under the heading; left out when the page has none. */
    description?: string;
    /** An icon drawn above the heading, or beside it on a phone, such as a lucide-react icon at 24px. */
    icon?: ReactNode;
}

/**
 * Draw a card whose whole surface links to a page.
 *
 * The heading is an `<h3>`, because the card sits under the landing page's
 * own `<h1>` in a list of peers, and the entire card is the link so the
 * click target is as large as the card. The icon and heading share a header
 * element so the stylesheet can stack them or set them side by side.
 *
 * @param props - The link, the heading, and the optional description and icon.
 * @returns The card.
 */
export function LinkCard({ href, title, description, icon }: ILinkCardProps) {
    return (
        <Link href={href} className={styles.card}>
            <div className={styles.card__header}>
                {icon && <div className={styles.card__icon}>{icon}</div>}
                <h3 className={styles.card__title}>{title}</h3>
            </div>
            {description && <p className={styles.card__description}>{description}</p>}
        </Link>
    );
}
