'use client';

/**
 * @fileoverview Dialog that renames one language.
 *
 * A language's native name is the text visitors read in the public language
 * switcher, and its English name is what the admin pages show. Both are typed
 * once when the language is added, and either can turn out wrong or read
 * badly, so the Languages tab opens this dialog from each row to correct them
 * without deleting the language and losing its translations.
 *
 * @module modules/localization/components/admin/LanguageNamesDialog
 */

import { useCallback, useState, type FormEvent } from 'react';
import type { ILanguageSummary } from '@/types';
import { MAX_LANGUAGE_NAME_LENGTH } from '@/types';
import { Stack } from '../../../../components/layout';
import { Button } from '../../../../components/ui/Button';
import { Field } from '../../../../components/ui/Field';
import { Input } from '../../../../components/ui/Input';
import { updateLanguage } from '../../api/client';
import styles from './LocalizationAdmin.module.scss';

/** Props for {@link LanguageNamesDialog}. */
export interface ILanguageNamesDialogProps {
    /** The language being renamed, carrying the saved names to start from. */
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
 * Edit and save a language's English and native names.
 *
 * Both fields start from the saved names, and Save stays disabled until one of
 * them differs and both are valid. Only the names that changed are sent, so a
 * save never rewrites a field the administrator did not touch.
 *
 * @param props - The language and the callbacks the tab supplies.
 * @returns The dialog body.
 */
export function LanguageNamesDialog({ language, onCancel, onSaved, onError }: ILanguageNamesDialogProps) {
    const [name, setName] = useState(language.name);
    const [nativeName, setNativeName] = useState(language.nativeName);
    const [saving, setSaving] = useState(false);
    const nameId = `localization-language-name-${language.code}`;
    const nativeNameId = `localization-language-native-name-${language.code}`;
    const nameError = describeNameError(name);
    const nativeNameError = describeNameError(nativeName);
    const nameChanged = name.trim() !== language.name;
    const nativeNameChanged = nativeName.trim() !== language.nativeName;
    const canSave = (nameChanged || nativeNameChanged) && !nameError && !nativeNameError;

    /**
     * Save the changed names, then hand control back to the tab. Errors are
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
                ...(nativeNameChanged ? { nativeName: nativeName.trim() } : {})
            });
            onSaved();
        } catch (error) {
            onError(error);
        } finally {
            setSaving(false);
        }
    }, [canSave, language.code, name, nameChanged, nativeName, nativeNameChanged, onError, onSaved]);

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
                <div className={styles.dialog_actions}>
                    <Button type="button" variant="ghost" size="sm" onClick={onCancel} disabled={saving}>
                        Cancel
                    </Button>
                    <Button type="submit" variant="primary" size="sm" loading={saving} disabled={!canSave}>
                        Save names
                    </Button>
                </div>
            </Stack>
        </form>
    );
}
