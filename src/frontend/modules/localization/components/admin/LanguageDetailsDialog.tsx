'use client';

/**
 * @fileoverview Dialog that edits one language's names and flag.
 *
 * A language's native name and flag are what visitors see in the public
 * language switcher, and its English name is what the admin pages show. All
 * three are set when the language is added, and any of them can turn out wrong
 * or read badly, so the Languages tab opens this dialog from each row to
 * correct them without deleting the language and losing its translations.
 *
 * @module modules/localization/components/admin/LanguageDetailsDialog
 */

import { useCallback, useState, type FormEvent } from 'react';
import type { ILanguageSummary } from '@/types';
import { MAX_LANGUAGE_NAME_LENGTH } from '@/types';
import { Stack } from '../../../../components/layout';
import { Button } from '../../../../components/ui/Button';
import { Field } from '../../../../components/ui/Field';
import { Input } from '../../../../components/ui/Input';
import { updateLanguage } from '../../api/client';
import { describeFlagError } from '../../lib/describeFlagError';
import { LanguageFlagField } from './LanguageFlagField';
import styles from './LocalizationAdmin.module.scss';

/** Props for {@link LanguageDetailsDialog}. */
export interface ILanguageDetailsDialogProps {
    /** The language being edited, carrying the saved values to start from. */
    language: ILanguageSummary;
    /** Closes the dialog without saving. */
    onCancel: () => void;
    /** Called after a successful save, so the tab can reload and confirm it. */
    onSaved: () => void;
    /** Called with the error when the save fails, so the tab can show why. */
    onError: (error: unknown) => void;
}

/**
 * Explain what is wrong with a name, using the same rule the backend applies,
 * so the administrator sees the problem before saving rather than as a 400.
 *
 * @param value - The name as typed.
 * @returns The message to show under the field, or undefined when the name is acceptable.
 */
function describeNameError(value: string): string | undefined {
    const length = value.trim().length;
    let message: string | undefined;
    if (length === 0) {
        message = 'Enter a name.';
    } else if (length > MAX_LANGUAGE_NAME_LENGTH) {
        message = `Shorten the name to ${MAX_LANGUAGE_NAME_LENGTH} characters or fewer.`;
    }
    return message;
}

/**
 * Edit and save a language's English name, native name, and flag.
 *
 * Every field starts from the saved value, and Save stays disabled until one
 * of them differs and all are valid. Only the fields that changed are sent, so
 * a save never rewrites a field the administrator did not touch. The flag is
 * only required to be valid when it changed: a deployment whose tree-shake
 * list drops a flag a language already uses would otherwise block every
 * name-only edit, even though that save omits the flag and the backend
 * accepts it. The field still shows the problem, so the administrator can see
 * that the switcher has no flag for this language.
 *
 * @param props - The language and the callbacks the tab supplies.
 * @returns The dialog body.
 */
export function LanguageDetailsDialog({ language, onCancel, onSaved, onError }: ILanguageDetailsDialogProps) {
    const [name, setName] = useState(language.name);
    const [nativeName, setNativeName] = useState(language.nativeName);
    const [flag, setFlag] = useState(language.flag);
    const [saving, setSaving] = useState(false);
    const nameId = `localization-language-name-${language.code}`;
    const nativeNameId = `localization-language-native-name-${language.code}`;
    const flagId = `localization-language-flag-${language.code}`;
    const nameError = describeNameError(name);
    const nativeNameError = describeNameError(nativeName);
    const flagError = describeFlagError(flag);
    const nameChanged = name.trim() !== language.name;
    const nativeNameChanged = nativeName.trim() !== language.nativeName;
    const flagChanged = flag.trim().toUpperCase() !== language.flag;
    const canSave = (nameChanged || nativeNameChanged || flagChanged) && !nameError && !nativeNameError && !(flagChanged && flagError);

    /**
     * Save the changed fields, then hand control back to the tab. Errors are
     * passed up rather than shown here, so the tab reports them in the same
     * toast style as its other actions.
     *
     * @param event - The form submission, from the Save button or the Enter key.
     */
    const handleSubmit = useCallback(async (event: FormEvent) => {
        event.preventDefault();
        if (!canSave) {
            return;
        }
        setSaving(true);
        try {
            await updateLanguage(language.code, {
                ...(nameChanged ? { name: name.trim() } : {}),
                ...(nativeNameChanged ? { nativeName: nativeName.trim() } : {}),
                ...(flagChanged ? { flag: flag.trim() } : {})
            });
            onSaved();
        } catch (error) {
            onError(error);
        } finally {
            setSaving(false);
        }
    }, [canSave, flag, flagChanged, language.code, name, nameChanged, nativeName, nativeNameChanged, onError, onSaved]);

    return (
        <form onSubmit={event => void handleSubmit(event)}>
            <Stack gap="md">
                <Field
                    label="Native name, shown in the switcher"
                    htmlFor={nativeNameId}
                    hint="What visitors read in the language switcher, written in the language itself."
                    error={nativeNameError}
                >
                    <Input
                        id={nativeNameId}
                        size="sm"
                        lang={language.code}
                        dir={language.direction}
                        value={nativeName}
                        invalid={Boolean(nativeNameError)}
                        onChange={event => setNativeName(event.target.value)}
                    />
                </Field>
                <Field
                    label="English name"
                    htmlFor={nameId}
                    hint="What the admin pages and the language's toasts call it."
                    error={nameError}
                >
                    <Input
                        id={nameId}
                        size="sm"
                        value={name}
                        invalid={Boolean(nameError)}
                        onChange={event => setName(event.target.value)}
                    />
                </Field>
                <LanguageFlagField id={flagId} value={flag} onChange={setFlag} />
                <div className={styles.dialog_actions}>
                    <Button type="button" variant="ghost" size="sm" onClick={onCancel} disabled={saving}>
                        Cancel
                    </Button>
                    <Button type="submit" variant="primary" size="sm" loading={saving} disabled={!canSave}>
                        Save
                    </Button>
                </div>
            </Stack>
        </form>
    );
}
