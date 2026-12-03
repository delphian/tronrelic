/**
 * @fileoverview The counterparty check's form and result, without page chrome.
 *
 * The check is served inside a CMS page body as the
 * `tools:counterparty-check` widget, and the CMS page supplies the heading
 * and text around it, so this component draws no page header of its own.
 *
 * The visitor enters someone else's address and says whether they are about
 * to send to it or receive from it. Anyone can run the check: the server
 * decides from the session whether to run the full check or the reduced one,
 * so the form is the same for everyone. When a signed-out visitor signs in
 * after a reduced check, the form runs the check again so the withheld
 * signals fill in without another click.
 *
 * Nothing runs on load. The check is a user-triggered action, so its loading
 * state is allowed, and a link carrying `?address=` only fills the field.
 */
'use client';

import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { ShieldCheck } from 'lucide-react';
import type { CounterpartyDirection, ICounterpartyCheckResult } from '@/types';
// Direct import (not the modules/user barrel) keeps component CSS out of the bundle.
import { useAuthSession } from '../../../user/components/SessionProvider';
import { Stack } from '../../../../components/layout';
import { Card } from '../../../../components/ui/Card';
import { Field } from '../../../../components/ui/Field';
import { Input } from '../../../../components/ui/Input';
import { SegmentedControl } from '../../../../components/ui/SegmentedControl';
import { Button } from '../../../../components/ui/Button';
import { isValidTronAddress } from '../../../../lib/tronAddress';
import { useTranslation } from '../../../localization/hooks/useTranslation';
import { checkCounterparty } from '../../api/client';
import { apiErrorMessage } from '../../api/apiErrorMessage';
import { CounterpartyCheckReport } from './CounterpartyCheckReport';
import styles from './CounterpartyCheck.module.scss';

/** Props for {@link CounterpartyCheckForm}. */
interface ICounterpartyCheckFormProps {
    /**
     * Address to start with, taken from the page link's `?address=`, which
     * the address chip menu sends. Read once, so it never overrides typing.
     */
    initialAddress?: string;
    /**
     * Direction to start with, taken from `?direction=`. Anything other than
     * `send` or `receive` falls back to `send`, the more common question.
     */
    initialDirection?: string;
}

/**
 * Counterparty check form.
 *
 * @param props - Component props.
 * @param props.initialAddress - Address the field starts with.
 * @param props.initialDirection - Direction the choice starts on.
 * @returns The check card, with the report once a check has run.
 */
export function CounterpartyCheckForm({ initialAddress = '', initialDirection = 'send' }: ICounterpartyCheckFormProps) {
    const { t } = useTranslation();
    const { isLoggedIn } = useAuthSession();
    const inputId = useId();
    const [address, setAddress] = useState(initialAddress.trim());
    const [direction, setDirection] = useState<CounterpartyDirection>(initialDirection === 'receive' ? 'receive' : 'send');
    const [addressError, setAddressError] = useState<string | null>(null);
    const [requestError, setRequestError] = useState<string | null>(null);
    const [result, setResult] = useState<ICounterpartyCheckResult | null>(null);
    const [loading, setLoading] = useState(false);
    // The session state at the previous render, so the effect below can tell
    // the moment of signing in apart from simply being signed in.
    const wasLoggedIn = useRef(isLoggedIn);

    /**
     * Run the check for an address and direction, replacing any earlier
     * result. Takes its inputs as arguments so the re-run after sign-in uses
     * the values of the result it replaces, not whatever the visitor has
     * typed since.
     *
     * @param target - The address to check.
     * @param side - Whether the visitor is sending or receiving.
     */
    const runCheck = useCallback(async (target: string, side: CounterpartyDirection) => {
        setLoading(true);
        setRequestError(null);
        try {
            setResult(await checkCounterparty(target, side));
        } catch (error) {
            setResult(null);
            setRequestError(apiErrorMessage(error, t('tools.counterpartyCheck.error.failed', 'The check could not be run. Try again.')));
        } finally {
            setLoading(false);
        }
    }, [t]);

    /**
     * Validate the field and run the check. The address is checked in the
     * browser first so a typo gets an immediate message beside the field
     * rather than a round trip.
     *
     * @param event - The form submission, whose default page reload is cancelled.
     */
    const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        const trimmed = address.trim();
        if (!isValidTronAddress(trimmed)) {
            setAddressError(t('tools.counterpartyCheck.error.address', 'Enter a valid TRON address. It starts with T and is 34 characters long.'));
        } else {
            setAddressError(null);
            void runCheck(trimmed, direction);
        }
    };

    /**
     * Re-run a reduced check at the moment the visitor signs in, so the
     * signals withheld while signed out appear without a second click. It
     * reacts only to the change from signed out to signed in, never to the
     * result itself, because a server that still answers with a reduced check,
     * such as for a session that has expired, would otherwise be asked again
     * after every answer.
     */
    useEffect(() => {
        const justSignedIn = isLoggedIn && !wasLoggedIn.current;
        wasLoggedIn.current = isLoggedIn;
        if (justSignedIn && result && !result.signedIn) {
            void runCheck(result.address, result.direction);
        }
    }, [isLoggedIn, result, runCheck]);

    return (
        <div className={styles.container}>
            <Card>
                <Stack gap="md">
                    <form className={styles.form} onSubmit={handleSubmit} noValidate>
                        <Field
                            label={t('tools.counterpartyCheck.addressLabel', 'Address to check')}
                            htmlFor={inputId}
                            hint={t('tools.counterpartyCheck.addressHint', 'The address you are about to pay, or the one you will receive money from.')}
                            error={addressError ?? undefined}
                        >
                            <Input
                                id={inputId}
                                value={address}
                                onChange={event => {
                                    setAddress(event.target.value);
                                    setAddressError(null);
                                }}
                                placeholder="T..."
                                autoComplete="off"
                                spellCheck={false}
                                invalid={addressError !== null}
                                className={styles.address_input}
                            />
                        </Field>
                        <div className={styles.controls}>
                            <SegmentedControl<CounterpartyDirection>
                                label={t('tools.counterpartyCheck.directionLabel', 'What are you about to do?')}
                                value={direction}
                                onChange={setDirection}
                                options={[
                                    { id: 'send', label: t('tools.counterpartyCheck.direction.send', 'Send to it') },
                                    { id: 'receive', label: t('tools.counterpartyCheck.direction.receive', 'Receive from it') }
                                ]}
                            />
                            <Button type="submit" variant="primary" loading={loading} icon={<ShieldCheck size={18} />}>
                                {t('tools.counterpartyCheck.submit', 'Check address')}
                            </Button>
                        </div>
                    </form>

                    {/* Not a live region: the button already announces that it is working. */}
                    {loading && (
                        <p className={styles.progress}>
                            {t('tools.counterpartyCheck.progress', 'Checking the address and its recent history. This can take a few seconds.')}
                        </p>
                    )}

                    {requestError && <p className={styles.error} role="alert">{requestError}</p>}

                    {result && <CounterpartyCheckReport result={result} />}
                </Stack>
            </Card>
        </div>
    );
}
