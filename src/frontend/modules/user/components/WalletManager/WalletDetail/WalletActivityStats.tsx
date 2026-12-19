'use client';

/**
 * @fileoverview The wallet's all-time figures, shown when a wallet finishes
 * syncing. It folds two once-separate concerns into one section: the
 * timestamp-only activity rollups (transactions, active days, longest streak,
 * first and last activity) and the TRON-native resource totals (energy and
 * bandwidth consumed, fees and resource TRX burned).
 *
 * Ten figures are too many for tiles: a grid of ten boxes leaves orphans,
 * spends more area on borders than on numbers, and fills a screen. They are
 * drawn as statement-style figure lists instead, labels on the left and
 * right-aligned values on the right.
 *
 * The figures form two groups of five, activity and resources, each in its own
 * single-column list, side by side when the panel is wide and stacked when it
 * is not. One list flowing into as many columns as fit would mix the two groups
 * across its rows and leave the tenth figure alone on a row of three.
 */

import type { IFigureListRow, IWalletActivityStats, IWalletResourceTotals } from '@/types';
import { Panel } from '../../../../../components/ui/Panel';
import { FigureList } from '../../../../../components/ui/FigureList';
import { Grid } from '../../../../../components/layout';
import { ClientTime } from '../../../../../components/ui/ClientTime';
import { formatCount, formatTrxFromSun } from '../../../lib/walletFormat';

/**
 * Props for {@link WalletActivityStats}.
 */
interface IWalletActivityStatsProps {
    /** The all-time activity rollups for the wallet. */
    stats: IWalletActivityStats;
    /** The all-time energy/bandwidth/fee totals, merged into the same section. */
    resources: IWalletResourceTotals;
}

/**
 * Render the wallet's all-time activity rollups and TRON resource totals as two
 * grouped figure lists in one panel.
 *
 * @param props - {@link IWalletActivityStatsProps}.
 * @returns The merged activity and resources panel.
 */
export function WalletActivityStats({ stats, resources }: IWalletActivityStatsProps) {
    const activityRows: IFigureListRow[] = [
        { key: 'transactions', label: 'Transactions', value: formatCount(stats.totalTransactions) },
        { key: 'active-days', label: 'Active days', value: formatCount(stats.activeDays) },
        { key: 'streak', label: 'Longest streak', value: formatCount(stats.longestStreakDays), unit: 'days' },
        {
            key: 'first',
            label: 'First activity',
            value: stats.firstActivityAt ? <ClientTime date={stats.firstActivityAt} format="date" /> : '—'
        },
        {
            key: 'last',
            label: 'Last activity',
            value: stats.lastActivityAt ? <ClientTime date={stats.lastActivityAt} format="date" /> : '—'
        }
    ];
    const resourceRows: IFigureListRow[] = [
        { key: 'energy', label: 'Energy used', value: formatCount(resources.energyConsumed) },
        { key: 'bandwidth', label: 'Bandwidth used', value: formatCount(resources.bandwidthConsumed) },
        { key: 'fees', label: 'Total fees', value: formatTrxFromSun(resources.feeSun) },
        { key: 'energy-burned', label: 'Energy burned', value: formatTrxFromSun(resources.energyFeeSun) },
        { key: 'bandwidth-burned', label: 'Bandwidth burned', value: formatTrxFromSun(resources.bandwidthFeeSun) }
    ];

    return (
        <Panel title="Activity" meta="All time">
            <Grid columns="responsive" gap="md" noBackgroundImage>
                <FigureList columns="single" label="Activity" rows={activityRows} />
                <FigureList columns="single" label="Resources and fees" rows={resourceRows} />
            </Grid>
        </Panel>
    );
}
