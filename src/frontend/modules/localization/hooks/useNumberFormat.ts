'use client';

/**
 * @fileoverview Hook returning a number formatter bound to a language.
 *
 * Figures written with `toLocaleString()` and no locale follow the server's
 * default during server rendering and the visitor's browser settings after
 * hydration, so the two disagree for any visitor whose browser is not set to
 * English. Binding the formatter to a language both sides know avoids that.
 *
 * @module modules/localization/hooks/useNumberFormat
 */

import { useContext, useMemo } from 'react';
import { formatNumber } from '@/types';
import type { INumberFormatOptions, INumberFormatter } from '@/types';
import { LocalizationContext } from '../components/LocalizationProvider';

/**
 * Get a formatter that writes figures in the page's language, or in a fixed
 * language when one is given.
 *
 * Pass `'en'` to keep figures in English on a page whose other figures are not
 * yet formatted through this hook, because a page mixing two number styles is
 * harder to read than one in English throughout. Leave it out once every
 * figure on the page goes through the hook.
 *
 * @param language - Fixed language to write in, or undefined to follow the page.
 * @returns A formatter whose identity changes only when the language does.
 */
export function useNumberFormat(language?: string): INumberFormatter {
    const { language: pageLanguage } = useContext(LocalizationContext);
    const bound = language ?? pageLanguage;

    const formatter = useMemo<INumberFormatter>(() => ({
        language: bound,
        /** Write one figure in the bound language. */
        format: (value: number | bigint, options?: INumberFormatOptions) => formatNumber(value, bound, options)
    }), [bound]);

    return formatter;
}
