/**
 * @fileoverview The stake calculator's form and results, without page chrome.
 *
 * The calculator appears in two places: its own fixed page, and inside a CMS
 * page body as an embedded widget. Keeping the form separate from the page
 * header lets both render the same calculator, and lets a CMS page supply its
 * own heading and text around it.
 *
 * Calculates energy and bandwidth from a TRX stake amount (forward), or TRX
 * required to produce a target energy amount (reverse), using live network
 * parameters from the backend.
 */
'use client';

import { useId, useState } from 'react';
import { Calculator } from 'lucide-react';
import { Stack } from '../../../../components/layout';
import { Card } from '../../../../components/ui/Card';
import { Input } from '../../../../components/ui/Input';
import { Button } from '../../../../components/ui/Button';
import { useTranslation } from '../../../localization/hooks/useTranslation';
import { useNumberFormat } from '../../../localization/hooks/useNumberFormat';
import { estimateStakeFromTrx, estimateStakeFromEnergy } from '../../api/client';
import type { IStakeEstimate } from '../../types';
import styles from './StakeCalculator.module.scss';

/**
 * Bidirectional stake calculator form.
 *
 * Users can fill in either TRX or Energy — the other field calculates
 * automatically using the current network ratio. Both directions call
 * the backend to use live TronGrid parameters. Nothing is shown until the
 * visitor asks for a calculation, so the server renders the empty form and
 * the loading state belongs to a user-triggered action.
 */
export function StakeCalculatorForm() {
    const [trxInput, setTrxInput] = useState('');
    const [energyInput, setEnergyInput] = useState('');
    const [result, setResult] = useState<IStakeEstimate | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [loading, setLoading] = useState(false);
    const { t } = useTranslation();
    // Pinned to English until every figure on the page follows the page's language.
    const { format } = useNumberFormat('en');
    // A page can embed the calculator more than once, so each instance needs
    // its own input ids for the labels to point at the right field.
    const trxInputId = useId();
    const energyInputId = useId();
    const failedMessage = t('tools.stakeCalculator.error.failed', 'Calculation failed');

    /** Calculate from TRX amount. */
    const handleFromTrx = async () => {
        const trx = Number(trxInput);
        if (!trx || trx < 1) return;

        setLoading(true);
        setError(null);
        try {
            const data = await estimateStakeFromTrx(trx);
            setResult(data);
            setEnergyInput(String(Math.round(data.energy)));
        } catch (err) {
            setError(err instanceof Error ? err.message : failedMessage);
        } finally {
            setLoading(false);
        }
    };

    /** Calculate from energy target. */
    const handleFromEnergy = async () => {
        const energy = Number(energyInput);
        if (!energy || energy < 1) return;

        setLoading(true);
        setError(null);
        try {
            const data = await estimateStakeFromEnergy(energy);
            setResult(data);
            setTrxInput(String(data.trx));
        } catch (err) {
            setError(err instanceof Error ? err.message : failedMessage);
        } finally {
            setLoading(false);
        }
    };

    return (
        <div className={styles.container}>
            <Card>
                <Stack gap="md">
                    <div className={styles.fields}>
                        <div className={styles.field_group}>
                            <label className={styles.label} htmlFor={trxInputId}>{t('tools.stakeCalculator.trxLabel', 'TRX to Stake')}</label>
                            <div className={styles.input_row}>
                                <Input
                                    id={trxInputId}
                                    type="number"
                                    min="1"
                                    value={trxInput}
                                    onChange={e => setTrxInput(e.target.value)}
                                    placeholder={t('tools.stakeCalculator.trxPlaceholder', 'Enter TRX amount')}
                                    onKeyDown={e => e.key === 'Enter' && handleFromTrx()}
                                />
                                <Button variant="primary" onClick={handleFromTrx} disabled={loading || !trxInput} loading={loading}>
                                    <Calculator size={18} />
                                    {t('tools.stakeCalculator.calculate', 'Calculate')}
                                </Button>
                            </div>
                        </div>

                        <div className={styles.divider}>
                            <span className={styles.divider__text}>{t('tools.stakeCalculator.or', 'or')}</span>
                        </div>

                        <div className={styles.field_group}>
                            <label className={styles.label} htmlFor={energyInputId}>{t('tools.stakeCalculator.energyLabel', 'Target Energy')}</label>
                            <div className={styles.input_row}>
                                <Input
                                    id={energyInputId}
                                    type="number"
                                    min="1"
                                    value={energyInput}
                                    onChange={e => setEnergyInput(e.target.value)}
                                    placeholder={t('tools.stakeCalculator.energyPlaceholder', 'Enter energy amount')}
                                    onKeyDown={e => e.key === 'Enter' && handleFromEnergy()}
                                />
                                <Button variant="primary" onClick={handleFromEnergy} disabled={loading || !energyInput} loading={loading}>
                                    <Calculator size={18} />
                                    {t('tools.stakeCalculator.calculate', 'Calculate')}
                                </Button>
                            </div>
                        </div>
                    </div>

                    {error && <p className={styles.error}>{error}</p>}

                    {result && (
                        <div className={styles.results}>
                            <div className={styles.stat_grid}>
                                <div className={styles.stat}>
                                    <span className={styles.stat__label}>{t('tools.stakeCalculator.trxRequired', 'TRX Required')}</span>
                                    <span className={styles.stat__value}>{format(result.trx)}</span>
                                </div>
                                <div className={styles.stat}>
                                    <span className={styles.stat__label}>{t('tools.stakeCalculator.energy', 'Energy')}</span>
                                    <span className={styles.stat__value}>{format(result.energy)}</span>
                                </div>
                                <div className={styles.stat}>
                                    <span className={styles.stat__label}>{t('tools.stakeCalculator.bandwidth', 'Bandwidth')}</span>
                                    <span className={styles.stat__value}>{format(result.bandwidth)}</span>
                                </div>
                                <div className={styles.stat}>
                                    <span className={styles.stat__label}>{t('tools.stakeCalculator.energyPerTrx', 'Energy / TRX')}</span>
                                    <span className={styles.stat__value}>{result.energyPerTrx}</span>
                                </div>
                                <div className={styles.stat}>
                                    <span className={styles.stat__label}>{t('tools.stakeCalculator.bandwidthPerTrx', 'Bandwidth / TRX')}</span>
                                    <span className={styles.stat__value}>{result.bandwidthPerTrx}</span>
                                </div>
                            </div>
                        </div>
                    )}
                </Stack>
            </Card>
        </div>
    );
}
