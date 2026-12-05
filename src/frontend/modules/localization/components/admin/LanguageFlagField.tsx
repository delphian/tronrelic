'use client';

/**
 * @fileoverview Form field for the country code of a language's switcher flag.
 *
 * The add form and the edit dialog on the Languages tab both ask for the flag,
 * so they share this field. It previews the flag and names the country under
 * the input as the administrator types, because a two-letter code is easy to
 * get wrong (`SV` is El Salvador, not Sweden) and the preview catches that
 * before the flag reaches the public switcher.
 *
 * @module modules/localization/components/admin/LanguageFlagField
 */

import { CountryFlag } from '../../../../components/ui/CountryFlag';
import { Field } from '../../../../components/ui/Field';
import { Input } from '../../../../components/ui/Input';
import { describeFlagError } from '../../lib/describeFlagError';
import styles from './LocalizationAdmin.module.scss';

/** English country names, used to confirm which country a typed code means. */
const COUNTRY_NAMES = new Intl.DisplayNames(['en'], { type: 'region' });

/** Props for {@link LanguageFlagField}. */
export interface ILanguageFlagFieldProps {
    /** Element id of the input, so the label points at it. */
    id: string;
    /** The code as typed so far. */
    value: string;
    /** Receives the new text on every keystroke. */
    onChange: (value: string) => void;
    /** Layout class from the form the field sits in. */
    className?: string;
}

/**
 * Name the country a valid code stands for, or return nothing. A subdivision
 * code such as `GB-WLS` has no region name in `Intl`, so it shows the code.
 *
 * @param code - A code the flag set has a flag for.
 * @returns The English country name, or the code itself when `Intl` has no name for it.
 */
function describeCountry(code: string): string {
    let name = code.toUpperCase();
    try {
        name = COUNTRY_NAMES.of(name) ?? name;
    } catch {
        // `Intl.DisplayNames` throws on a subdivision code; the code itself is shown instead.
    }
    return name;
}

/**
 * Render the flag input with its preview or its error underneath.
 *
 * @param props - Input id, value, change handler, and layout class.
 * @returns The labelled field.
 */
export function LanguageFlagField({ id, value, onChange, className }: ILanguageFlagFieldProps) {
    const code = value.trim();
    const error = describeFlagError(code);
    const preview = code !== '' && !error && (
        <span className={styles.flag_preview}>
            <CountryFlag code={code} />
            {describeCountry(code)}
        </span>
    );

    return (
        <Field label="Flag" htmlFor={id} className={className} hint={preview} error={error}>
            <Input
                id={id}
                size="sm"
                value={value}
                placeholder="ES, BR"
                maxLength={6}
                autoComplete="off"
                invalid={Boolean(error)}
                onChange={event => onChange(event.target.value)}
            />
        </Field>
    );
}
