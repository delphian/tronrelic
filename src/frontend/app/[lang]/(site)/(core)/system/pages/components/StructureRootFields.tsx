'use client';

/**
 * @fileoverview The form fields of one root of the page structure.
 *
 * The Structure tab edits a root's fields in two places: the panel of an
 * existing root and the "Add a root" panel. Both draw this one set of fields,
 * so the labels, hints, and limits cannot drift apart. The component holds no
 * state of its own: the caller owns the draft and decides when to save it.
 */

import { useId } from 'react';
import { Field } from '../../../../../../../components/ui/Field';
import { Input } from '../../../../../../../components/ui/Input';
import { Switch } from '../../../../../../../components/ui/Switch';
import { Textarea } from '../../../../../../../components/ui/Textarea';
import { SearchTitleField } from '../../../../../../../modules/menu';
import styles from './StructureRootFields.module.scss';

/** The editable fields of a root, as the form holds them while the admin types. */
export interface IStructureRootDraft {
    /** The root's name, shown as its breadcrumb step and landing page heading. */
    label: string;
    /** The root-relative address the breadcrumb step links to, such as `/articles`. */
    url: string;
    /** Text shown under the landing page heading and to search engines. */
    description: string;
    /** The landing page's `<title>` for search engines; empty uses the name followed by the site name. */
    seoTitle: string;
    /** Whether the pages module serves the landing page at the address itself. */
    servesLandingPage: boolean;
}

/** Longest name the backend accepts, repeated here so the field stops the admin at the same point. */
const MAX_LABEL_LENGTH = 80;

/** Longest address the backend accepts. */
const MAX_URL_LENGTH = 120;

/** Longest description the backend accepts. */
const MAX_DESCRIPTION_LENGTH = 500;

/** Rows the description field shows, enough for a two-sentence description on a phone without scrolling inside the field. */
const DESCRIPTION_ROWS = 3;

/** Props for {@link StructureRootFields}. */
interface IStructureRootFieldsProps {
    /** The values the fields show. */
    draft: IStructureRootDraft;
    /** Called with the whole draft whenever one field changes. */
    onChange: (draft: IStructureRootDraft) => void;
    /** True while a save is running, so the fields cannot change under it. */
    disabled?: boolean;
}

/**
 * Draw the name, address, description, search title, and landing page switch
 * of a root.
 *
 * @param props - The draft, the change handler, and whether the fields are locked.
 * @returns The fields.
 */
export function StructureRootFields({ draft, onChange, disabled = false }: IStructureRootFieldsProps) {
    const labelId = useId();
    const urlId = useId();
    const descriptionId = useId();
    const seoTitleId = useId();

    return (
        <div className={styles.wrap}>
            <div className={styles.fields}>
                <Field label="Name" htmlFor={labelId} hint="Shown as the breadcrumb step and as the landing page heading.">
                    <Input
                        id={labelId}
                        value={draft.label}
                        onChange={(event) => onChange({ ...draft, label: event.target.value })}
                        maxLength={MAX_LABEL_LENGTH}
                        disabled={disabled}
                        placeholder="Articles"
                    />
                </Field>
                <Field label="Address" htmlFor={urlId} hint="Where the breadcrumb step links to. Lowercase letters, digits, and hyphens, starting with /.">
                    <Input
                        id={urlId}
                        className={styles.address}
                        value={draft.url}
                        onChange={(event) => onChange({ ...draft, url: event.target.value })}
                        maxLength={MAX_URL_LENGTH}
                        disabled={disabled}
                        spellCheck={false}
                        placeholder="/articles"
                    />
                </Field>
                <Field
                    label="Description"
                    htmlFor={descriptionId}
                    hint="Shown under the landing page heading and to search engines."
                    className={styles.wide}
                >
                    <Textarea
                        id={descriptionId}
                        value={draft.description}
                        onChange={(event) => onChange({ ...draft, description: event.target.value })}
                        maxLength={MAX_DESCRIPTION_LENGTH}
                        disabled={disabled}
                        rows={DESCRIPTION_ROWS}
                    />
                </Field>
                <SearchTitleField
                    id={seoTitleId}
                    value={draft.seoTitle}
                    onChange={(seoTitle) => onChange({ ...draft, seoTitle })}
                    disabled={disabled}
                    className={styles.wide}
                />
                <Field
                    inline
                    label="Serve the landing page"
                    hint="On: the pages module serves this address and lists the root's pages there as cards. Off: another page already lives at this address, such as the Tools menu's /tools, and the root only adds the breadcrumb step."
                    className={styles.wide}
                >
                    <Switch
                        on={draft.servesLandingPage}
                        onChange={(next) => onChange({ ...draft, servesLandingPage: next })}
                        aria-label="Serve the landing page"
                        disabled={disabled}
                    />
                </Field>
            </div>
        </div>
    );
}
