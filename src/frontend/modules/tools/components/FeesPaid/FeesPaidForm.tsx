/**
 * @fileoverview The fees paid check's form and result, without page chrome.
 *
 * The check is served inside a CMS page body as the `tools:fees-paid` widget,
 * and the CMS page supplies the heading and text around it, so this component
 * draws no page header of its own.
 *
 * The visitor enters any wallet address and gets what that wallet burned in
 * fees on its recent contract calls. Nothing is signed and no wallet is
 * connected, and the check is the same for a signed-out visitor.
 *
 * The span of history a check covers is read on the server and passed in, so
 * the form states it in the first HTML. A link carrying a valid `?address=`
 * runs the check once on load, so a shared link opens on its answer. That is
 * the visitor's own request, so the loading state it shows is allowed.
 */
'use client';

import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Flame } from 'lucide-react';
import type { IFeesPaidResult, IFeesPaidWindow } from '@/types';
import { Card } from '../../../../components/ui/Card';
import { Field } from '../../../../components/ui/Field';
import { Input } from '../../../../components/ui/Input';
import { Button } from '../../../../components/ui/Button';
import { isValidTronAddress } from '../../../../lib/tronAddress';
import { useTranslation } from '../../../localization/hooks/useTranslation';
import { checkFeesPaid } from '../../api/client';
import { describeFeesPaidFailure } from './describeFeesPaidFailure';
import { describeFeesPaidSpan } from './describeFeesPaidSpan';
import { FeesPaidResultPanel } from './FeesPaidResultPanel';
import styles from './FeesPaid.module.scss';

/** Props for {@link FeesPaidForm}. */
interface IFeesPaidFormProps {
    /**
     * The span of stored chain history, read on the server by the widget's
     * fetcher. Null when it could not be read, and then the form says so
     * instead of naming a number of days.
     */
    historyWindow?: IFeesPaidWindow | null;
    /**
     * Address to start with, taken from the page link's `?address=`, which
     * the address chip menu sends. Read once, so it never overrides typing.
     */
    initialAddress?: string;
}

/**
 * Fees paid check form.
 *
 * @param props - Component props.
 * @param props.historyWindow - The span of history a check covers, or null.
 * @param props.initialAddress - Address the field starts with, checked once on load when valid.
 * @returns The check card, with the result once a check has run.
 */
export function FeesPaidForm({ historyWindow = null, initialAddress = '' }: IFeesPaidFormProps) {
    const { t } = useTranslation();
    const inputId = useId();
    const [address, setAddress] = useState(initialAddress.trim());
    const [addressError, setAddressError] = useState<string | null>(null);
    const [requestError, setRequestError] = useState<string | null>(null);
    const [result, setResult] = useState<IFeesPaidResult | null>(null);
    const [loading, setLoading] = useState(false);
    // Whether the forwarded address has been checked, so the effect below
    // runs it once however many times React runs the effect.
    const ranForwarded = useRef(false);
    // Counts checks started, so an answer that arrives after a newer check
    // began is dropped instead of replacing the newer one.
    const latestCheck = useRef(0);

    /**
     * Run the check for an address, replacing any earlier result.
     *
     * @param target - The address to check, already validated in the browser.
     */
    const runCheck = useCallback(async (target: string) => {
        const check = ++latestCheck.current;
        setLoading(true);
        setRequestError(null);
        try {
            const answer = await checkFeesPaid(target);
            if (check === latestCheck.current) {
                setResult(answer);
            }
        } catch (error) {
            if (check === latestCheck.current) {
                setResult(null);
                setRequestError(describeFeesPaidFailure(error, t));
            }
        } finally {
            if (check === latestCheck.current) {
                setLoading(false);
            }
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
            setAddressError(t('tools.feesPaid.error.address', 'Enter a valid TRON address. It starts with T and is 34 characters long.'));
        } else {
            setAddressError(null);
            void runCheck(trimmed);
        }
    };

    /**
     * Check the address a link carried, once, after hydration. An address
     * that is not valid only fills the field, so the visitor can correct it.
     */
    useEffect(() => {
        const forwarded = initialAddress.trim();
        if (!ranForwarded.current && isValidTronAddress(forwarded)) {
            ranForwarded.current = true;
            void runCheck(forwarded);
        }
    }, [initialAddress, runCheck]);

    return (
        <div className={styles.container}>
            <Card>
                <form className={styles.form} onSubmit={handleSubmit} noValidate>
                    <Field
                        label={t('tools.feesPaid.addressLabel', 'TRON wallet address')}
                        htmlFor={inputId}
                        hint={t('tools.feesPaid.addressHint', 'Read-only. We look at public chain data; no wallet connection or signature.')}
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
                        <p className={styles.coverage}>
                            {historyWindow
                                ? t('tools.feesPaid.coverage', 'Covers contract calls, such as USDT transfers, from {span}.', {
                                    span: describeFeesPaidSpan(historyWindow.days, t)
                                })
                                : t('tools.feesPaid.coverageUnknown', 'Fee history could not be read just now, so a check may fail until it is back.')}
                        </p>
                        <Button type="submit" variant="primary" loading={loading} icon={<Flame size={18} />}>
                            {t('tools.feesPaid.submit', 'Check fees')}
                        </Button>
                    </div>
                </form>

                {/* Not a live region: the button already announces that it is working. */}
                {loading && (
                    <p className={styles.progress}>
                        {t('tools.feesPaid.progress', 'Reading this wallet\'s contract calls and their receipts. This can take a few seconds.')}
                    </p>
                )}

                {requestError && <p className={styles.error} role="alert">{requestError}</p>}

                {/* Always in the page, so a screen reader announces the answer
                    when it arrives. It is empty until then, and the stylesheet
                    gives it space only once it holds a result. */}
                <div className={styles.result} aria-live="polite">
                    {result && !loading && <FeesPaidResultPanel result={result} />}
                </div>
            </Card>
        </div>
    );
}
