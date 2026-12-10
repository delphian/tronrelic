'use client';

/**
 * @fileoverview The Page flow panel on the Analytics tab of `/system/traffic`.
 *
 * The landing-page table says where visits start, but not what people did
 * next, which is the question an operator asks about a page that draws
 * traffic. This panel takes one page and shows the next page each visit went
 * to, every page reached later, how many visits stopped there, and the goals
 * reached afterwards, such as clicks through to a rental market.
 *
 * Follows the page's global period picker and bot filter like the panels
 * around it, and reloads on the shared refresh clock. Client-only and fetched
 * after mount, as every panel on this admin-gated page is; earlier figures stay
 * on screen while a refresh reloads them, and give way to a loading line when
 * the operator changes the page or the scope. The figures come from
 * `GET /api/admin/users/analytics/page-flow`, the same read the
 * `tronrelic-get-page-flow` AI tool uses.
 */

import { useMemo, useState, type FormEvent } from 'react';
import type { IFigureListRow, IPageFlow, IPageFlowStep, PageFlowScope } from '@/types';
import { MAX_PAGE_FLOW_PATH_LENGTH, normalizePageFlowPath } from '@/types';
import { Panel } from '../../../../../components/ui/Panel';
import { FigureList } from '../../../../../components/ui/FigureList';
import { SegmentedControl } from '../../../../../components/ui/SegmentedControl';
import { Field } from '../../../../../components/ui/Field';
import { Input } from '../../../../../components/ui/Input';
import { Button } from '../../../../../components/ui/Button';
import { Table, Thead, Tbody, Tr, Th, Td } from '../../../../../components/ui/Table';
import { useNumberFormat } from '../../../../localization';
import { adminGetPageFlow } from '../../../api';
import type { AnalyticsPeriod, ICustomDateRange, IGoalReadOptions } from '../../../api';
import { useLatestRead } from '../../../hooks/useLatestRead';
import { BarList } from '../BarList';
import { PanelBody } from '../PanelBody';
import styles from './PageFlowPanel.module.scss';

/** The page followed when the panel first opens, the one most visits land on. */
const DEFAULT_PATH = '/';

/** Rows in each list. Enough to cover the pages people actually move between without a long tail of single visits. */
const LIST_LIMIT = 15;

/** The two sets of visits the panel can follow. */
const SCOPE_OPTIONS: ReadonlyArray<{ id: PageFlowScope; label: string; title: string }> = [
    { id: 'entry', label: 'Landed here', title: 'Follow visits that started on this page, the same visits the landing-page table counts.' },
    { id: 'any', label: 'Viewed it', title: 'Follow every visit that viewed this page at any point, from its first view.' }
];

/**
 * Props for the Page flow panel, all supplied by the page's global controls.
 */
interface IPageFlowPanelProps {
    /** The global period picker's preset. */
    period: AnalyticsPeriod;
    /** The custom range when the picker is on "custom", else undefined. */
    customRange?: ICustomDateRange;
    /** Whether the global bot filter includes known bots. */
    includeBots: boolean;
    /** The page's shared refresh clock; each tick reloads the figures in place. */
    refreshSignal?: number;
}

/**
 * Follow the visits that viewed one page and show where they went.
 *
 * The path field only takes effect when submitted, so typing a long path does
 * not fire a request per keystroke. The value goes through the same
 * `normalizePageFlowPath` rule the backend applies, so a pasted full URL works
 * and a value the backend would refuse is explained beside the field instead.
 *
 * @param props - The window, bot filter, and refresh clock from the page.
 * @returns The panel.
 */
export function PageFlowPanel({ period, customRange, includeBots, refreshSignal }: IPageFlowPanelProps) {
    const { format } = useNumberFormat();
    const [draftPath, setDraftPath] = useState(DEFAULT_PATH);
    const [draftError, setDraftError] = useState<string | null>(null);
    const [path, setPath] = useState(DEFAULT_PATH);
    const [scope, setScope] = useState<PageFlowScope>('entry');

    const options = useMemo<IGoalReadOptions & { limit: number }>(
        () => ({ period, customRange, excludeBots: !includeBots, limit: LIST_LIMIT }),
        [period, customRange, includeBots]
    );

    /** Load the flow for the applied path and scope; re-created on any input change or refresh tick. */
    const loadFlow = useMemo(
        () => () => adminGetPageFlow(path, scope, options),
        // refreshSignal is a dependency so each tick makes a new loader and reloads.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [path, scope, options, refreshSignal]
    );
    const flow = useLatestRead<IPageFlow>(loadFlow);

    /**
     * Apply the typed path, normalized the way the backend normalizes it, or
     * explain why it cannot name a page.
     *
     * @param event - The form submission, whose default navigation is prevented.
     */
    const applyPath = (event: FormEvent<HTMLFormElement>): void => {
        event.preventDefault();
        const normalized = normalizePageFlowPath(draftPath);
        if (normalized === null) {
            setDraftError(`Enter a path starting with "/", up to ${MAX_PAGE_FLOW_PATH_LENGTH} characters, or a full URL.`);
        } else {
            setDraftError(null);
            setDraftPath(normalized);
            setPath(normalized);
        }
    };

    const data = flow.data;
    const sessions = data?.sessions ?? 0;
    // True while the figures on screen still describe the previous page or
    // scope. The Follow button and the panel body both wait on it, so a
    // changed selection never shows the old results, or an empty message
    // written for the new selection, before its answer arrives. A background
    // refresh of the same page and scope leaves the figures in place.
    const awaitingSelection = flow.loading && data !== null && (data.path !== path || data.scope !== scope);

    /**
     * Write a count with its share of the followed visits, so a reader can
     * compare rows without dividing in their head.
     *
     * @param value - Visits for the row.
     * @returns The count followed by its percentage of all followed visits.
     */
    const withShare = (value: number): string => (
        sessions > 0
            ? `${format(value)} (${format(value / sessions, { style: 'percent', maximumFractionDigits: 0 })})`
            : format(value)
    );

    /**
     * Turn page steps into bar rows drawn by visits.
     *
     * @param steps - The next or reached pages.
     * @returns Rows for `BarList`, keyed by path.
     */
    const toBarRows = (steps: IPageFlowStep[]) => steps.map(step => ({
        key: step.path,
        label: <span className={styles.path} title={step.path}>{step.path}</span>,
        value: step.sessions,
        figure: withShare(step.sessions)
    }));

    const summary: IFigureListRow[] = data
        ? [
            { key: 'sessions', label: 'Visits', value: format(data.sessions) },
            { key: 'visitors', label: 'Visitors', value: format(data.visitors) },
            {
                key: 'exits',
                label: <span title="Visits that viewed no other page afterwards. Reloads of this page do not count as moving on.">Went nowhere else</span>,
                value: withShare(data.exits)
            },
            {
                key: 'moved',
                label: 'Moved on',
                value: withShare(data.sessions - data.exits)
            }
        ]
        : [];

    return (
        <Panel
            title="Page flow"
            titleAs="h3"
            meta={(
                <span title="A visit is a run of one browser's page views with gaps under 30 minutes, counted in the window it started in. Accounts on the ignore list, and known bots unless the bot filter includes them, are left out.">
                    Where visits went after <code className={styles.code}>{path}</code>
                </span>
            )}
            actions={(
                <SegmentedControl
                    label="Which visits to follow"
                    value={scope}
                    options={SCOPE_OPTIONS}
                    onChange={setScope}
                />
            )}
        >
            <div className={styles.body}>
                <form className={styles.form} onSubmit={applyPath}>
                    {/* No visible label: the panel title and the line beside it
                        already name the field, and leaving it out lets the
                        input and the button share a top edge. */}
                    <Field
                        hint="The page to follow: a path such as /resource-markets, or a full URL."
                        error={draftError ?? undefined}
                        className={styles.form__field}
                    >
                        <Input
                            aria-label="Page to follow"
                            value={draftPath}
                            onChange={(event) => setDraftPath(event.target.value)}
                            invalid={draftError !== null}
                            spellCheck={false}
                            autoComplete="off"
                        />
                    </Field>
                    <Button type="submit" variant="secondary" loading={awaitingSelection}>
                        Follow
                    </Button>
                </form>

                <PanelBody
                    loading={flow.loading && (data === null || awaitingSelection)}
                    error={flow.error}
                    empty={sessions === 0}
                    emptyMessage={scope === 'entry'
                        ? 'No visits started on this page in this window. Try "Viewed it" for pages people reach by clicking through.'
                        : 'No visits viewed this page in this window.'}
                >
                    {data && (
                        <div className={styles.content}>
                            <FigureList rows={summary} label="Page flow totals" />

                            <div className={styles.columns}>
                                <section className={styles.section}>
                                    <h4 className={styles.section__title}>Next page</h4>
                                    {data.next.length === 0 ? (
                                        <p className={styles.note}>No visit went on to another page.</p>
                                    ) : (
                                        <BarList label="Next page after this one" rows={toBarRows(data.next)} />
                                    )}
                                </section>

                                <section className={styles.section}>
                                    <h4 className={styles.section__title}>Reached later</h4>
                                    {data.reached.length === 0 ? (
                                        <p className={styles.note}>No visit reached another page.</p>
                                    ) : (
                                        <BarList label="Every page reached later in the visit" rows={toBarRows(data.reached)} />
                                    )}
                                </section>
                            </div>

                            <section className={styles.section}>
                                <h4 className={styles.section__title}>Goals reached afterwards</h4>
                                {data.goals.length === 0 ? (
                                    <p className={styles.note}>No goals were reached after this page.</p>
                                ) : (
                                    <div className={styles.plain_table}>
                                        <Table variant="compact" stackAt="phone" className={styles.table}>
                                            <Thead>
                                                <Tr>
                                                    <Th scope="col">Goal</Th>
                                                    <Th scope="col" width="shrink" numeric>Events</Th>
                                                    <Th scope="col" width="shrink" numeric>Visits</Th>
                                                    <Th scope="col" width="shrink" numeric>Visitors</Th>
                                                </Tr>
                                            </Thead>
                                            <Tbody>
                                                {data.goals.map(goal => (
                                                    <Tr key={goal.goal}>
                                                        <Td className={styles.code}>{goal.goal}</Td>
                                                        <Td label="Events" numeric>{format(goal.events)}</Td>
                                                        <Td label="Visits" numeric>{withShare(goal.sessions)}</Td>
                                                        <Td label="Visitors" numeric muted>{format(goal.visitors)}</Td>
                                                    </Tr>
                                                ))}
                                            </Tbody>
                                        </Table>
                                    </div>
                                )}
                            </section>
                        </div>
                    )}
                </PanelBody>
            </div>
        </Panel>
    );
}
