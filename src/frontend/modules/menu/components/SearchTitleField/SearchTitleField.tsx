/**
 * @fileoverview Form field for a landing page's search title.
 *
 * A menu category and a page structure root both serve a landing page, and
 * both store an optional `seoTitle` that replaces the label in the page's
 * `<title>`. The two admin forms share this field so the label, the hint,
 * and the character count read the same in both places.
 *
 * Search engines show roughly 60 characters of a title before cutting it
 * off, so the hint counts toward `SEARCH_TITLE_LIMITS.budget`. The backend
 * accepts up to `SEARCH_TITLE_LIMITS.max`, so the input stops there.
 *
 * @module modules/menu/components/SearchTitleField
 */

'use client';

import { SEARCH_TITLE_LIMITS } from '@/types';
import { Field } from '../../../../components/ui/Field';
import { Input } from '../../../../components/ui/Input';

/** Props for the search title field. */
export interface ISearchTitleFieldProps {
    /** Id for the input, so the label points at it. */
    id: string;
    /** The title as currently typed; empty means the label is used. */
    value: string;
    /** Receives the new text on every keystroke. */
    onChange: (value: string) => void;
    /** Disables the input while the form saves. */
    disabled?: boolean;
    /** Class for the field wrapper, so a grid form can give it a full row. */
    className?: string;
}

/**
 * Build the hint under the field.
 *
 * An admin needs to know two things while typing: what an empty field does,
 * and whether the title is already longer than search results show. The
 * count is shown either way so the second answer is visible before it
 * becomes a problem.
 *
 * @param length - Characters typed so far, after trimming.
 * @returns The hint text.
 */
function buildHint(length: number): string {
    const { budget } = SEARCH_TITLE_LIMITS;
    let hint = `Leave empty to use the label followed by "| TronRelic". ${length} of ${budget} characters.`;
    if (length > budget) {
        hint = `${length} of ${budget} characters. Search results usually cut a title off after about ${budget}.`;
    }

    return hint;
}

/**
 * Text input for the title search engines show for a landing page.
 *
 * @param props - The input id, current value, change handler, disabled flag,
 *   and wrapper class.
 * @returns The labelled field with its character count.
 */
export function SearchTitleField({ id, value, onChange, disabled, className }: ISearchTitleFieldProps) {
    return (
        <Field label="Search title" htmlFor={id} hint={buildHint(value.trim().length)} className={className}>
            <Input
                id={id}
                value={value}
                onChange={(e) => onChange(e.target.value)}
                maxLength={SEARCH_TITLE_LIMITS.max}
                placeholder="What the page offers, in words people search for | TronRelic"
                disabled={disabled}
            />
        </Field>
    );
}
