/**
 * @fileoverview A country flag drawn as an image of its SVG.
 *
 * The world clocks widget, the language switcher, and the Languages tab of
 * `/system/localization` all show a flag beside text. They share this
 * component so the flags look the same everywhere and every flag comes from
 * the single lookup in `resolveCountryFlag`, which holds only the flags this
 * build includes.
 *
 * The flag is decorative. The text beside it, or a label on its container,
 * says what it stands for, so it has empty alt text and screen readers skip
 * it. It sizes to the surrounding font, so it lines up with whatever text it
 * sits next to.
 */

import { cn } from '../../../lib/cn';
import { resolveCountryFlag } from './resolveCountryFlag';
import styles from './CountryFlag.module.scss';

/** Props for {@link CountryFlag}. */
export interface ICountryFlagProps {
    /** Country or subdivision code of the flag to draw, such as `ES` or `GB-WLS`. */
    code: string;
    /** Extra class for the caller's own spacing, or to set `--country-flag-height`. */
    className?: string;
}

/**
 * Draw the flag for a country code, or nothing when this build has no flag
 * for it, so a mistyped, empty, or unlisted code never shows a broken image.
 *
 * @param props - The code, and an optional class.
 * @returns The flag image, or null for an empty or unknown code.
 */
export function CountryFlag({ code, className }: ICountryFlagProps) {
    const source = resolveCountryFlag(code);
    return source === null ? null : (
        // The source is a data URL, which needs none of next/image's resizing; the CSP allows `data:` images.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={source} alt="" className={cn(styles.flag, className)} />
    );
}
