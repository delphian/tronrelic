'use client';

/**
 * @fileoverview Links to the current page in its other published languages.
 *
 * The switcher lists only the languages the page actually exists in, so a
 * visitor is never sent to a `/zh/...` address that would 404. It works the
 * list out from the public snapshot the root layout seeded and the path in the
 * address bar, which keeps it correct after client-side navigation without a
 * request of its own. On a page that exists only in English it renders
 * nothing.
 *
 * Each entry shows the language's flag, when one is set on
 * `/system/localization`, before its label. On pages 768px wide or narrower
 * the caller can ask for flags only, which is how a header row on a phone
 * fits six languages. That switch is made in CSS against the same `body`
 * container query the mobile tab bar uses, so the server and the browser
 * render the same markup and nothing changes on a resize. The hidden label
 * stays in the link for screen readers.
 *
 * Each entry is a plain anchor rather than a Next.js `Link`. Changing language
 * changes the `[lang]` segment at the top of the route, and a full page load
 * is what guarantees the `<html lang>` attribute, the catalog, and the
 * surrounding navigation all switch together.
 *
 * Clicking a language other than the current one reports the switch with a
 * beacon before the browser leaves the page, which is what the Switches tab of
 * `/system/localization` counts. The link itself is never delayed or blocked
 * by the report.
 *
 * @module modules/localization/components/LanguageSwitcher
 */

import type { ReactElement } from 'react';
import { usePathname } from 'next/navigation';
import { Languages } from 'lucide-react';
import { DEFAULT_LANGUAGE, findPublishedLanguages, localizePath, resolveLocalizedPath } from '@/types';
import { CountryFlag, resolveCountryFlag } from '../../../../components/ui/CountryFlag';
import { cn } from '../../../../lib/cn';
import { useLocalization } from '../../hooks/useLocalization';
import { sendLanguageSwitch } from '../../lib/sendLanguageSwitch';
import styles from './LanguageSwitcher.module.scss';

/**
 * The default language is never in the snapshot, so its labels and flag live
 * here. English shows the United Kingdom flag.
 */
const DEFAULT_LANGUAGE_LABELS = { name: 'English', nativeName: 'English', flag: 'GB' };

/** Props for {@link LanguageSwitcher}. */
interface ILanguageSwitcherProps {
    /** Show each language by its own name or by its short code. */
    display?: 'native' | 'code';
    /**
     * On pages 768px wide or narrower, show only each language's flag
     * (`flags`) or keep the label beside it (`labels`). Defaults to `labels`,
     * so a caller with room on a phone, such as the tab bar's menu panel,
     * keeps the names.
     */
    mobileDisplay?: 'flags' | 'labels';
}

/**
 * Render the language links for the current page.
 *
 * @param props - Label style on wider screens and on phones.
 * @returns A navigation list of language links, or null when the page exists only in English.
 */
export function LanguageSwitcher({ display = 'native', mobileDisplay = 'labels' }: ILanguageSwitcherProps) {
    const { language, config } = useLocalization();
    const pathname = usePathname() ?? '/';
    const { path } = resolveLocalizedPath(pathname, config);
    const published = findPublishedLanguages(config, path);
    const compact = mobileDisplay === 'flags';

    let content: ReactElement | null = null;
    if (published.length > 0) {
        const options = [
            { code: DEFAULT_LANGUAGE, ...DEFAULT_LANGUAGE_LABELS },
            ...config.languages.filter(entry => published.includes(entry.code))
        ];
        content = (
            <nav className={styles.switcher} aria-label="Language">
                <Languages size={16} aria-hidden="true" className={cn(styles.icon, compact && styles.icon_compact)} />
                <ul className={styles.list}>
                    {options.map(option => {
                        const isCurrent = option.code === language;
                        const code = option.code.toUpperCase();
                        const hasFlag = resolveCountryFlag(option.flag) !== null;
                        // On phones a language without a flag shows its short
                        // code instead, unless the label already is the code.
                        const showCodeOnPhones = compact && !hasFlag && display === 'native';
                        const hideLabelOnPhones = compact && (hasFlag || showCodeOnPhones);
                        /**
                         * Report the switch as the visitor leaves the page; a click on
                         * the current language reloads the same page and is not a switch.
                         */
                        const handleClick = () => {
                            if (!isCurrent) {
                                sendLanguageSwitch({ path, from: language, to: option.code });
                            }
                        };
                        return (
                            <li key={option.code}>
                                <a
                                    href={localizePath(path, option.code)}
                                    hrefLang={option.code}
                                    lang={option.code}
                                    title={option.name}
                                    aria-current={isCurrent ? 'page' : undefined}
                                    className={cn(styles.link, isCurrent && styles.link_current, compact && styles.link_compact)}
                                    onClick={handleClick}
                                >
                                    <CountryFlag code={option.flag} />
                                    <span className={hideLabelOnPhones ? styles.label_compact : undefined}>
                                        {display === 'code' ? code : option.nativeName}
                                    </span>
                                    {showCodeOnPhones && (
                                        <span className={styles.code_compact} aria-hidden="true">{code}</span>
                                    )}
                                </a>
                            </li>
                        );
                    })}
                </ul>
            </nav>
        );
    }

    return content;
}
